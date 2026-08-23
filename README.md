# WA-BOT Control Panel v2

A local multi-user control panel for running the official `razzaqinspires/wa-bot-esm` open-source bot.

## Core concept

Every browser session gets an isolated workspace:

```text
workspaces/
└── <session-id>/
    └── bot/
```

A user can either:

1. **Git Clone Official** — the panel clones only:
   `https://github.com/razzaqinspires/wa-bot-esm.git`
2. **Upload ZIP** — the archive is safely extracted and then subjected to the same strict identity validation.

The panel does **not** accept an arbitrary Git repository as a bot source.

## Strict validation

Before a bot can be installed or started, the panel checks:

- Git remote origin matches the official repository.
- `package.json` name is `wa-bot-esm`.
- Project uses ESM.
- `npm start` points to `src/index.js`.
- Baileys dependency exists.
- Required source files exist.
- Uploaded ZIP paths are checked against Zip Slip/path traversal.
- A workspace that fails validation is deleted.

This is an allowlist, not a claim that arbitrary JavaScript is safe. Do not run untrusted modifications inside the official workspace.

## Features

- Per-session isolated workspace
- Official Git clone
- ZIP upload + safe extraction
- Strict project validation
- `npm install`
- Start / Stop / Restart
- PID and uptime
- Live process logs
- Host RAM usage
- Node process memory details
- CPU core count and load average
- File Manager tree
- Workspace directory display
- Workspace deletion

## Requirements

- Node.js 20+
- Git
- npm
- `unzip` command (for ZIP upload)

## Install

Copy the `panel/` directory into the root of `wa-bot-esm`.

Add this to `package.json`:

```json
"panel": "node panel/server.js"
```

Then:

```bash
npm run panel
```

Open:

```text
http://localhost:3000
```

## Multi-user model

Each browser receives a random panel session ID and therefore a separate workspace.

This is intended for a trusted/local environment. It is not an authentication system.

For public hosting, add real authentication, HTTPS, rate limits, process/resource quotas, and OS/container isolation.

## Security notes

The panel executes Node.js from the validated workspace. Anyone with access to the panel can start code that has passed the project's identity checks. Do not expose this service publicly without a proper security boundary.

The official repository URL is intentionally hard-coded:

```text
https://github.com/razzaqinspires/wa-bot-esm.git
```

Update that constant only when publishing a new official repository.
