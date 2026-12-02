# Reader Comments Service (`services/comments`)

Minimal, self-contained Hono + `node:sqlite` (`WAL`) comment service for `reubenpeterpaul.com` (`/radar/*.html` and `/blog/*.html`), designed for Railway with a persistent `/data` volume, first-party anti-abuse defenses, HMAC-signed 1-tap Telegram moderation, and a least-privilege curation API for Breeze.

## Stack & Guarantees

- **Zero native C++ addons:** Built on Node.js `>=22` `node:sqlite` (`DatabaseSync`, `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`) + `hono` + `@hono/node-server`.
- **Railway Volume Guard:** In `NODE_ENV=production` (unless `ALLOW_EPHEMERAL_DB=true`), startup verifies `dirname(COMMENTS_DB_PATH)` (`/data`) is mounted and writable, refusing to start on ephemeral container filesystems so redeploys never silently wipe reader notes.
- **Server-signed single-use `formToken` + WebCrypto PoW:** `GET /comments` issues an HMAC-signed `formToken` binding `{ jti, slug, ipHash, issuedAtMs, powBits }` (`3s..2h` server-clock window, redeemed once via `consumed_nonces`) plus a first-party SHA-256 work token (`POW_BITS`, default `16` in production).
- **Privacy-preserving abuse controls & burst circuit breaker:** Extracts client IP from `X-Real-IP` or the **rightmost** `X-Forwarded-For` hop, stores only `HMAC-SHA256(HMAC_SECRET, ip)` hashes, enforces `3/min` & `10/hr` per-IP limits, rejects duplicate notes (`409`) and invisible/tag Unicode (`400`), and trips an automatic site-wide pause (`BURST_LIMIT_5M`, default `12` notes in 5m) on abnormal spikes.
- **Hybrid quarantine & `data-nosnippet`:** Clean 0-URL plain-text notes publish immediately (`201`); notes with `1` URL or prompt-injection / LLM-slop markers enter `quarantined` (`202`) until approved via 1-tap `/mod?action=approve...`. All rendered comment sections carry `data-nosnippet`.
- **Telegram link-preview crawler safety:** `GET /mod` never mutates SQLite state. Every signed link (`approve`, `delete`, `block`, `reply`, `pause`) renders a Gruvbox Dark / Warm Paper confirmation card whose action executes strictly on `POST /mod`.
- **Scoped Bot Curation & Orca Webhook:** `BOT_API_TOKEN` grants read + reversible quarantine access (`GET /api/bot/comments`, `POST /api/bot/quarantine`) without exposing permanent deletion, author replies, or DB backups. `ORCA_WEBHOOK_URL` emits non-blocking `comment.created`, `comment.quarantined`, and `comments.burst_paused` events.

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
   - `POW_BITS=16`
   - `BURST_LIMIT_5M=12`
   - `ADMIN_TOKEN=$(openssl rand -hex 32)`
   - `BOT_API_TOKEN=$(openssl rand -hex 32)`
   - `ORCA_WEBHOOK_URL=https://<your-orca-webhook-endpoint>`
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
