# Mimic Mania — real-time multiplayer voice-mimic party game
React + Vite + TypeScript client · Node.js + Express + Socket.IO server · JWT auth with role-based access.

## Run locally
```bash
cd server && cp .env.example .env      # set ADMIN_PASSWORD (min 8 chars)
npm install && npm start               # API + sockets on :3001
cd ../client && npm install && npm run dev   # http://localhost:5173 (proxied to :3001)
```
Open on a phone on the same Wi-Fi: `http://<your-pc-ip>:5173`. **Microphones only work on `localhost` or HTTPS** — for phones use a deploy or a tunnel (e.g. `cloudflared tunnel --url http://localhost:3001` after `npm run build`).

## Admin
Go to `/#/admin`, sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Create a pack → upload MP3/WAV (≤20 s, ≤10 MB) → preview → **Publish**. Players see only published packs. No packs ship with the game: until you publish one, hosts see "No packs published yet".

## Production (single server)
```bash
cd client && npm ci && npm run build
cd ../server && npm ci --omit=dev && ADMIN_PASSWORD='...' NODE_ENV=production node src/index.js
```
Server serves `client/dist`. Put it behind HTTPS (Render / Railway / Fly.io / a VPS with Caddy). Persist `DATA_DIR` (db.json + private audio). Or `docker build -t mimic . && docker run -p 3001:3001 -v mm:/data -e ADMIN_PASSWORD=... mimic`.
Run **one** server instance (rooms live in memory).

## Android
- **Easiest:** open the HTTPS URL in Chrome → ⋮ → *Add to Home screen* (installs as a PWA).
- **APK:** GitHub → Actions → *Android APK* → Run workflow with your deployed URL; download the artifact `app-debug.apk`. Also set `CORS_ORIGIN=https://localhost,capacitor://localhost` on the server. Release signing for Play Store is a separate step.

## How scoring works
Server decodes the original clip and each player's 16 kHz recording, extracts loudness + relative-pitch contours, aligns them with DTW and scores 0–100 (+10 best-mimic bonus). Scoring is server-side so clients can't fake scores.

## Security
Admin account only from env (bcrypt); HS256 JWT; every `/api/admin/*` route checks role server-side; login rate-limited; uploads validated by file content and decoded; audio stored outside any static dir and served only through authenticated endpoints that hide unpublished packs; helmet CSP.

## Tests
`cd server && npm test` — 21 end-to-end checks (auth, RBAC, upload validation, publish visibility, 2-player game + scoring).
