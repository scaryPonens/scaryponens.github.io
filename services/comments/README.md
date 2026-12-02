# Reader Comments Service (`services/comments`)

Minimal, self-contained Hono + `node:sqlite` (`WAL`) comment service for `reubenpeterpaul.com` (`/radar/*.html` and `/blog/*.html`), designed for Railway with a persistent `/data` volume and HMAC-signed 1-tap Telegram moderation.

## Stack & Guarantees

- **Zero native C++ addons:** Built on Node.js `>=22` `node:sqlite` (`DatabaseSync`, `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`) + `hono` + `@hono/node-server`.
- **Railway Volume Guard:** In `NODE_ENV=production` (unless `ALLOW_EPHEMERAL_DB=true`), startup verifies `dirname(COMMENTS_DB_PATH)` (`/data`) is mounted and writable, refusing to start on ephemeral container filesystems so redeploys never silently wipe reader notes.
- **Privacy-preserving abuse controls:** Raw visitor IPs are never stored; only `HMAC-SHA256(HMAC_SECRET, ip)` hashes are used for rate limiting (`3/min`, `10/hr`) and IP blocks.
- **Telegram link-preview crawler safety:** `GET /mod` never mutates SQLite state. Every signed link renders a Gruvbox Dark / Warm Paper confirmation card whose action executes strictly on `POST /mod`.

## Local Development

```bash
cd services/comments
npm install
npm test
npm run dev
```

## Deploying to Railway (When Ready)

1. Create a new Railway service pointed at `scaryPonens/scaryponens.github.io` with **Root Directory** set to `services/comments`. Railway detects `railway.json` and `Dockerfile` automatically.
2. Attach a **Railway Volume** mounted at `/data`.
   - Note: If Railway mounts `/data` owned by `root`, set `RAILWAY_RUN_UID=0` in Railway service variables so the container can write `/data/comments.sqlite` cleanly.
3. Configure environment variables (see `.env.example`):
   - `NODE_ENV=production`
   - `COMMENTS_DB_PATH=/data/comments.sqlite`
   - `ALLOWED_ORIGIN=https://reubenpeterpaul.com`
   - `SITE_BASE_URL=https://reubenpeterpaul.com`
   - `PUBLIC_BASE_URL=https://<your-railway-domain-or-custom-subdomain>`
   - `HMAC_SECRET=$(openssl rand -hex 32)`
   - `ADMIN_TOKEN=$(openssl rand -hex 32)`
   - `TELEGRAM_BOT_TOKEN=<bot-token>`
   - `TELEGRAM_CHAT_ID=<your-telegram-chat-id>`
4. Verify `GET https://<service-url>/healthz` returns `200 {"ok":true,"postingPaused":false}`.
5. Activate comments on `reubenpeterpaul.com` without touching code:
   - Set GitHub Actions repository variable `COMMENTS_API_URL=https://<service-url>` on `scaryPonens/scaryponens.github.io` and trigger **Deploy to GitHub Pages**.

## Snapshotting SQLite Backups

```bash
curl -fsSL \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  "https://<service-url>/admin/backup" \
  -o comments-backup-$(date +%F).sqlite
```
