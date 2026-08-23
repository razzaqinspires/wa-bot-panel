# WA-BOT Control Panel

Web control panel untuk menjalankan `src/index.js` dari project WA-BOT ESM.

## Fitur

- Start
- Stop
- Restart
- Status proses
- PID
- Uptime
- Live console logs
- Tidak membutuhkan framework web tambahan

## Instalasi

Salin folder `panel/` ke root repository:

```text
wa-bot-esm/
├── panel/
│   ├── server.js
│   └── public/
│       └── index.html
├── src/
└── package.json
```

Tambahkan script berikut ke `package.json`:

```json
"panel": "node panel/server.js"
```

Kemudian jalankan:

```bash
npm run panel
```

Buka:

```text
http://localhost:3000
```

## Catatan keamanan

Panel ini ditujukan untuk penggunaan lokal. Jangan mengekspos port panel ke internet tanpa menambahkan autentikasi dan kontrol akses.
