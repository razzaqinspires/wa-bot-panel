import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const publicDir = path.join(__dirname, 'public')
const PORT = Number(process.env.PANEL_PORT || 3000)

let botProcess = null
let logs = []
let startedAt = null

function addLog(type, message) {
  logs.push({ time: new Date().toISOString(), type, message: String(message) })
  if (logs.length > 500) logs.shift()
  console.log(`[${type}] ${message}`)
}

function startBot() {
  if (botProcess) return false

  addLog('SYSTEM', 'Starting WhatsApp bot...')

  botProcess = spawn(process.execPath, ['src/index.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe']
  })

  startedAt = Date.now()

  botProcess.stdout.on('data', data => addLog('BOT', data.toString().trim()))
  botProcess.stderr.on('data', data => addLog('ERROR', data.toString().trim()))

  botProcess.on('exit', (code, signal) => {
    addLog('SYSTEM', `Bot stopped. code=${code} signal=${signal || 'none'}`)
    botProcess = null
    startedAt = null
  })

  return true
}

function stopBot() {
  if (!botProcess) return false

  addLog('SYSTEM', 'Stopping bot...')
  botProcess.kill('SIGTERM')

  setTimeout(() => {
    if (botProcess) botProcess.kill('SIGKILL')
  }, 5000)

  return true
}

function restartBot() {
  if (botProcess) {
    stopBot()
    setTimeout(() => {
      if (!botProcess) startBot()
    }, 1500)
  } else {
    startBot()
  }
}

function status() {
  return {
    running: Boolean(botProcess),
    pid: botProcess?.pid || null,
    uptime: startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0,
    logs
  }
}

function json(res, data, code = 200) {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store'
  })
  res.end(JSON.stringify(data))
}

function serveFile(res, file) {
  const filePath = path.join(publicDir, file)
  if (!fs.existsSync(filePath)) {
    res.writeHead(404)
    return res.end('Not Found')
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  fs.createReadStream(filePath).pipe(res)
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)

  if (req.method !== 'GET') {
    res.writeHead(405)
    return res.end('Method Not Allowed')
  }

  if (url.pathname === '/') return serveFile(res, 'index.html')
  if (url.pathname === '/api/status') return json(res, status())
  if (url.pathname === '/api/logs') return json(res, { logs })

  if (url.pathname === '/api/start') {
    const started = startBot()
    return json(res, { success: started, ...status() })
  }

  if (url.pathname === '/api/stop') {
    const stopped = stopBot()
    return json(res, { success: stopped, ...status() })
  }

  if (url.pathname === '/api/restart') {
    restartBot()
    return json(res, { success: true, ...status() })
  }

  res.writeHead(404)
  res.end('Not Found')
})

server.listen(PORT, () => {
  console.log(`WA-BOT Control Panel: http://localhost:${PORT}`)
})

process.on('SIGINT', () => {
  stopBot()
  server.close(() => process.exit(0))
})
