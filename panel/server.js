import http from 'node:http'
import { spawn, execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const PUBLIC = path.join(__dirname, 'public')
const WORKSPACES = path.join(ROOT, 'workspaces')
const PORT = Number(process.env.PANEL_PORT || 3000)

// SECURITY: only this exact open-source repository is accepted.
// Change this value only when publishing a new official repository.
const OFFICIAL_REPO = 'https://github.com/razzaqinspires/wa-bot-esm.git'
const OFFICIAL_OWNER = 'razzaqinspires'
const OFFICIAL_NAME = 'wa-bot-esm'
const MAX_UPLOAD = 100 * 1024 * 1024
const MAX_JSON = 1 * 1024 * 1024

await fs.mkdir(WORKSPACES, { recursive: true })

const users = new Map()
const processes = new Map()

function safeId(value) {
  return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)
}

function userRoot(userId) {
  return path.join(WORKSPACES, safeId(userId))
}

function botRoot(userId) {
  return path.join(userRoot(userId), 'bot')
}

function manifestPath(userId) {
  return path.join(botRoot(userId), '.wa-bot-manifest.json')
}

function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd,
      timeout: 120000,
      maxBuffer: 4 * 1024 * 1024
    }, (error, stdout, stderr) => {
      if (error) return reject(new Error(stderr.trim() || error.message))
      resolve(stdout.trim())
    })
  })
}

function runCommand(command, args, cwd, timeout = 120000) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      cwd,
      timeout,
      maxBuffer: 8 * 1024 * 1024
    }, (error, stdout, stderr) => {
      if (error) return reject(new Error(stderr.trim() || error.message))
      resolve(stdout.trim())
    })
  })
}

function normalizeRepoUrl(input) {
  const raw = String(input || '').trim()
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return null
    if (u.hostname.toLowerCase() !== 'github.com') return null
    const parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/')
    if (parts.length !== 2) return null
    if (parts[0] !== OFFICIAL_OWNER || parts[1].replace(/\.git$/,'') !== OFFICIAL_NAME) return null
    return `https://github.com/${OFFICIAL_OWNER}/${OFFICIAL_NAME}.git`
  } catch {
    return null
  }
}

async function inspectBot(userId) {
  const dir = botRoot(userId)
  const checks = []
  const required = [
    'package.json',
    'src/index.js',
    'src/connection.js',
    'src/handler.js',
    'src/serializer.js',
    'src/config.js',
    'src/plugins/ping.js'
  ]

  for (const file of required) {
    try {
      await fs.access(path.join(dir, file))
      checks.push({ file, ok: true })
    } catch {
      checks.push({ file, ok: false })
    }
  }

  let pkg = null
  try {
    pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))
  } catch {}

  let origin = ''
  try {
    origin = await runGit(['config', '--get', 'remote.origin.url'], dir)
  } catch {}

  const normalizedOrigin = normalizeRepoUrl(origin) || null

  const packageOk =
    pkg?.name === 'wa-bot-esm' &&
    pkg?.type === 'module' &&
    typeof pkg?.scripts?.start === 'string' &&
    pkg?.scripts?.start.includes('src/index.js') &&
    pkg?.dependencies?.['@whiskeysockets/baileys'] !== undefined

  const requiredOk = checks.every(x => x.ok)
  const identityOk = normalizedOrigin === OFFICIAL_REPO
  const accepted = requiredOk && packageOk && identityOk

  return {
    accepted,
    origin,
    expectedOrigin: OFFICIAL_REPO,
    package: pkg ? {
      name: pkg.name,
      version: pkg.version,
      type: pkg.type,
      start: pkg.scripts?.start || null,
      baileys: pkg.dependencies?.['@whiskeysockets/baileys'] || null
    } : null,
    checks,
    validation: {
      requiredFiles: requiredOk,
      packageSignature: packageOk,
      officialOrigin: identityOk
    }
  }
}

async function writeManifest(userId, source, validation) {
  const manifest = {
    schema: 1,
    source,
    officialRepository: OFFICIAL_REPO,
    validatedAt: new Date().toISOString(),
    validation
  }
  await fs.writeFile(manifestPath(userId), JSON.stringify(manifest, null, 2))
}

async function ensureOfficialClone(userId) {
  const dir = botRoot(userId)
  await fs.rm(dir, { recursive: true, force: true })
  await fs.mkdir(userRoot(userId), { recursive: true })

  await runGit(['clone', '--depth', '1', OFFICIAL_REPO, dir], ROOT)
  const validation = await inspectBot(userId)

  if (!validation.accepted) {
    await fs.rm(dir, { recursive: true, force: true })
    throw new Error('Repository cloned, but strict identity validation failed.')
  }

  await writeManifest(userId, 'git-clone', validation)
  return validation
}

async function validateExisting(userId) {
  const validation = await inspectBot(userId)
  if (!validation.accepted) {
    await fs.rm(botRoot(userId), { recursive: true, force: true })
    throw new Error('The workspace is not an approved copy of the official bot.')
  }
  return validation
}

function publicUser(id) {
  return {
    id,
    createdAt: users.get(id)?.createdAt || null,
    botPath: botRoot(id)
  }
}

function getUser(req) {
  const id = safeId(req.headers['x-panel-user'])
  if (!id || !users.has(id)) return null
  return id
}

function processInfo(userId) {
  const p = processes.get(userId)
  if (!p) return { running: false, pid: null, rss: 0, uptime: 0 }

  let rss = 0
  try {
    rss = process.kill(p.pid, 0) ? 0 : 0
  } catch {}

  const usage = p.child.resourceUsage ? p.child.resourceUsage() : null
  return {
    running: !p.child.killed,
    pid: p.pid,
    rss: usage?.maxRSS ? usage.maxRSS * 1024 : 0,
    uptime: Math.floor((Date.now() - p.startedAt) / 1000)
  }
}

function startBot(userId) {
  if (processes.has(userId)) return false

  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: botRoot(userId),
    env: { ...process.env, NODE_ENV: process.env.NODE_ENV || 'production' },
    stdio: ['ignore', 'pipe', 'pipe']
  })

  const state = {
    child,
    pid: child.pid,
    startedAt: Date.now(),
    logs: []
  }
  processes.set(userId, state)

  const push = (type, data) => {
    const text = String(data).trim()
    if (!text) return
    state.logs.push({
      time: new Date().toISOString(),
      type,
      message: text
    })
    if (state.logs.length > 800) state.logs.shift()
  }

  child.stdout.on('data', d => push('BOT', d))
  child.stderr.on('data', d => push('ERROR', d))
  child.on('exit', (code, signal) => {
    push('SYSTEM', `Bot stopped. code=${code} signal=${signal || 'none'}`)
    processes.delete(userId)
  })

  return true
}

function stopBot(userId) {
  const state = processes.get(userId)
  if (!state) return false
  state.child.kill('SIGTERM')
  setTimeout(() => {
    if (processes.has(userId)) state.child.kill('SIGKILL')
  }, 5000)
  return true
}

async function installDependencies(userId) {
  await validateExisting(userId)
  await runCommand('npm', ['install', '--no-audit', '--no-fund'], botRoot(userId), 300000)
}

async function readTree(userId, relative = '', depth = 3) {
  await validateExisting(userId)
  const base = botRoot(userId)
  const target = path.resolve(base, relative || '.')
  if (!target.startsWith(base + path.sep) && target !== base) throw new Error('Invalid path')

  async function walk(dir, level) {
    if (level > depth) return []
    const entries = await fs.readdir(dir, { withFileTypes: true })
    const out = []
    for (const e of entries.sort((a,b) => a.name.localeCompare(b.name))) {
      if (['node_modules', '.git'].includes(e.name)) continue
      const full = path.join(dir, e.name)
      const item = { name: e.name, type: e.isDirectory() ? 'directory' : 'file' }
      if (e.isDirectory()) item.children = await walk(full, level + 1)
      else {
        const st = await fs.stat(full)
        item.size = st.size
      }
      out.push(item)
    }
    return out
  }

  return walk(target, 0)
}

async function systemStats(userId) {
  const bot = processInfo(userId)
  const mem = process.memoryUsage()
  const total = os.totalmem()
  const free = os.freemem()

  return {
    process: {
      pid: bot.pid,
      running: bot.running,
      rss: bot.rss,
      uptime: bot.uptime,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
      external: mem.external,
      arrayBuffers: mem.arrayBuffers
    },
    host: {
      totalMemory: total,
      freeMemory: free,
      usedMemory: total - free,
      usedPercent: ((total - free) / total) * 100,
      cpus: os.cpus().length,
      loadAverage: os.loadavg()
    }
  }
}

async function parseBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_JSON) throw new Error('Request too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : {}
}

// Minimal multipart parser for the ZIP upload route.
async function parseMultipart(req) {
  const contentType = req.headers['content-type'] || ''
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
  if (!match) throw new Error('Invalid multipart request')
  const boundary = Buffer.from(`--${match[1] || match[2]}`)
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_UPLOAD) throw new Error('ZIP exceeds 100 MB limit')
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks)
  const parts = []
  let start = body.indexOf(boundary)
  while (start !== -1) {
    const next = body.indexOf(boundary, start + boundary.length)
    if (next === -1) break
    const part = body.subarray(start + boundary.length + 2, next - 2)
    const sep = part.indexOf(Buffer.from('\r\n\r\n'))
    if (sep !== -1) {
      const headers = part.subarray(0, sep).toString('utf8')
      const data = part.subarray(sep + 4)
      parts.push({ headers, data })
    }
    start = next
  }
  const file = parts.find(p => /name="file"/i.test(p.headers))
  if (!file) throw new Error('ZIP file field is missing')
  return file.data
}

function isSafeZipEntry(name) {
  const normalized = path.posix.normalize(name.replaceAll('\\', '/'))
  return normalized !== '..' &&
    !normalized.startsWith('../') &&
    !normalized.startsWith('/') &&
    !path.posix.isAbsolute(normalized)
}

async function extractZipSafe(zipPath, dest) {
  // Use system unzip only after checking archive entry paths.
  const listing = await runCommand('unzip', ['-Z1', zipPath], ROOT)
  const entries = listing.split(/\r?\n/).filter(Boolean)
  if (entries.length > 5000) throw new Error('ZIP contains too many entries')
  for (const entry of entries) {
    if (!isSafeZipEntry(entry)) throw new Error(`Unsafe ZIP path: ${entry}`)
  }
  await fs.mkdir(dest, { recursive: true })
  await runCommand('unzip', ['-q', '-o', zipPath, '-d', dest], ROOT)
}

async function findProjectRoot(dir) {
  const direct = path.join(dir, 'package.json')
  try { await fs.access(direct); return dir } catch {}
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const dirs = entries.filter(x => x.isDirectory()).slice(0, 20)
  for (const d of dirs) {
    const candidate = path.join(dir, d.name, 'package.json')
    try { await fs.access(candidate); return path.join(dir, d.name) } catch {}
  }
  return null
}

function json(res, data, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function serve(res, file) {
  const target = path.join(PUBLIC, file)
  const data = await fs.readFile(target)
  res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain' })
  res.end(data)
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`)

    if (req.method === 'GET' && url.pathname === '/') return serve(res, 'index.html')
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, { ok: true, officialRepo: OFFICIAL_REPO })

    if (req.method === 'POST' && url.pathname === '/api/session') {
      const id = crypto.randomUUID()
      users.set(id, { createdAt: new Date().toISOString() })
      await fs.mkdir(userRoot(id), { recursive: true })
      return json(res, { id, user: publicUser(id), officialRepo: OFFICIAL_REPO })
    }

    const userId = getUser(req)
    if (!userId) return json(res, { error: 'Create a panel session first.' }, 401)

    if (req.method === 'POST' && url.pathname === '/api/clone') {
      const body = await parseBody(req)
      const normalized = normalizeRepoUrl(body.url)
      if (!normalized) return json(res, { error: `Only the official repository is allowed: ${OFFICIAL_REPO}` }, 400)
      const validation = await ensureOfficialClone(userId)
      return json(res, { success: true, source: 'git-clone', validation, path: botRoot(userId) })
    }

    if (req.method === 'POST' && url.pathname === '/api/upload') {
      const tmp = path.join(os.tmpdir(), `wa-bot-${crypto.randomUUID()}.zip`)
      try {
        const zip = await parseMultipart(req)
        await fs.writeFile(tmp, zip)
        const staging = path.join(userRoot(userId), 'upload-staging')
        await fs.rm(staging, { recursive: true, force: true })
        await extractZipSafe(tmp, staging)
        const project = await findProjectRoot(staging)
        if (!project) throw new Error('No package.json found in ZIP.')
        await fs.rm(botRoot(userId), { recursive: true, force: true })
        await fs.cp(project, botRoot(userId), { recursive: true })
        const validation = await inspectBot(userId)
        if (!validation.accepted) {
          await fs.rm(botRoot(userId), { recursive: true, force: true })
          throw new Error('Uploaded ZIP is not the approved open-source bot. It failed strict repository/package/file validation.')
        }
        await writeManifest(userId, 'zip-upload', validation)
        await fs.rm(staging, { recursive: true, force: true })
        return json(res, { success: true, source: 'zip-upload', validation, path: botRoot(userId) })
      } finally {
        await fs.rm(tmp, { force: true }).catch(() => {})
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/install') {
      await installDependencies(userId)
      return json(res, { success: true })
    }

    if (req.method === 'POST' && url.pathname === '/api/start') {
      await validateExisting(userId)
      const started = startBot(userId)
      return json(res, { success: started, process: processInfo(userId) })
    }

    if (req.method === 'POST' && url.pathname === '/api/stop') {
      return json(res, { success: stopBot(userId), process: processInfo(userId) })
    }

    if (req.method === 'POST' && url.pathname === '/api/restart') {
      await validateExisting(userId)
      stopBot(userId)
      setTimeout(() => {
        if (!processes.has(userId)) startBot(userId)
      }, 1200)
      return json(res, { success: true })
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const validation = await inspectBot(userId)
      return json(res, { user: publicUser(userId), validation, process: processInfo(userId), stats: await systemStats(userId), logs: processes.get(userId)?.logs || [] })
    }

    if (req.method === 'GET' && url.pathname === '/api/files') {
      const tree = await readTree(userId, url.searchParams.get('path') || '')
      return json(res, { tree })
    }

    if (req.method === 'POST' && url.pathname === '/api/delete-workspace') {
      stopBot(userId)
      await fs.rm(botRoot(userId), { recursive: true, force: true })
      return json(res, { success: true })
    }

    return json(res, { error: 'Not found' }, 404)
  } catch (error) {
    return json(res, { error: error.message || 'Internal error' }, 500)
  }
})

server.listen(PORT, () => {
  console.log(`WA-BOT Control Panel: http://localhost:${PORT}`)
  console.log(`Official repository: ${OFFICIAL_REPO}`)
})
