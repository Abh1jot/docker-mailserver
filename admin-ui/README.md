# Docker Mailserver Admin UI

Lightweight, self-contained companion Admin Dashboard for `docker-mailserver` (React + TypeScript + Tailwind frontend served by FastAPI, with persistent SQLite storage for support mailbox tracking and guaranteed notification retries).

## Features

- **Overview:** Container health, uptime, core daemon status grid (`postfix`, `dovecot`, `rspamd`, `rspamd-redis`, `fail2ban`, `changedetector`, `cron`, `rsyslog`), TLS certificate expiry, daily traffic counters, queue count, Fail2ban bans, and volume disk usage.
- **Read & Reply Mail:**
  - Unified **All Sent Archive** combining Postfix `sender_bcc_maps` archive (`sent-archive@azioncloud.com`) with every mailbox's `.Sent` folder (deduplicated by `Message-ID`).
  - Browse `INBOX`, `Sent`, `Junk`, and `Trash` for every mailbox with search and unread filters.
  - Safe sandboxed HTML preview (`<iframe sandbox="">`), plain-text toggle, attachment downloads, and read/unread state.
  - Direct **Reply** composer with `In-Reply-To` / `References` threading, relayed through an internal-only Docker IP (`mynetworks = 172.18.0.10/32`) so Rspamd **DKIM-signs** replies automatically.
- **Support Mailboxes & Guaranteed Alerts:**
  - Mark any mailbox as a **Support Mailbox** with independent **Alerts ON/OFF** toggles.
  - Background watcher polls every **8 seconds**, records seen messages idempotently in SQLite (`seen_messages`), and queues delivery jobs in `notification_deliveries`.
  - Automatic retries with exponential backoff (`15s → 30s → 60s → 120s → 300s → 600s → 900s`, up to **25 attempts**) — survives container restarts so notifications are never silently skipped.
  - Channels: **Discord Webhook**, **Telegram Bot**, **Email Alert**, **Custom JSON Webhook** (optional `X-Webhook-Secret`), plus **In-App Bell Badge / Browser Desktop Notifications**.
  - Per-channel **Test** button and live **Notification Delivery Log** with manual **Retry**.
- **Sent Mail Logs:** Correlates Postfix queue IDs across `mail.log` and `mail.log.1` (optional `.gz` rotated logs) with clickable per-mailbox summary cards, status filters (`sent`/`deferred`/`bounced`), search, delay, size, relay, and exact SMTP response.
- **Mail Queue:** Inspect queued messages (`postqueue -j`), **Send All Queued Now** (`postqueue -f`), **Retry** individual messages (`postqueue -i`), or delete queued items (`postsuper -d`).
- **Spam Check (Deliverability Audit):** One-click **0–100** score auditing `A`/`PTR` (FCrDNS via public DNS `1.1.1.1`/`8.8.8.8`), port `25` `STARTTLS`, TLS expiry, single DKIM signer check, `Fail2ban`, `SPOOF_PROTECTION`, per-domain `MX`/`SPF` (lookup count)/`DKIM` key match/`DMARC`, public RBL blacklists (transparently marking public-resolver-blocked zones like Spamhaus `127.255.255.254` as `skip`), and live bounce rate — with copyable **"How to Fix"** guidance.
- **Rate Limits:** View live Postfix limits and update message/connection/recipient rates, parallel concurrency, inter-send delay, and max message size with one-click presets (**Unlimited**, **Gmail-Friendly Warmup**, **Strict Anti-Abuse**). Persists to `postfix-main.cf` and reloads Postfix live.
- **Mailboxes & Quotas:** Search, create (with password generator), reset password, set/remove quota, and delete mailboxes.
- **Aliases:** View, create (including `@domain.com` catch-all), and delete virtual aliases (`postfix-virtual.cf`).
- **DNS & DKIM:** Live record checks with copy buttons and Rspamd DKIM key generation (`rspamadm dkim_keygen`).
- **Security & Fail2ban:** Active jails (`custom`, `dovecot`, `postfix`), banned/whitelisted IPs, manual ban/unban, and top offending IPs from failed SASL logins.
- **Raw Logs:** Filterable tail viewer for `mail.log` and `rspamd.log` with auto-refresh and severity highlighting.

## Environment Variables (`admin-ui.env`)

Store in `/opt/azion-mail/admin-ui.env` (mode `600`, **never commit to git**):

| Variable | Description |
| --- | --- |
| `ADMIN_USERNAME` | Login username (default: `admin`) |
| `ADMIN_PASSWORD_HASH` | PBKDF2-SHA256 hash (`pbkdf2_sha256$<iters>$<salt_b64>$<hash_b64>`; escape `$` as `$$` for Docker Compose `env_file`) |
| `SESSION_SECRET` | Random 64-hex secret for HMAC-signed `HttpOnly` session cookies |
| `MAIL_CONTAINER` | Target container name (default: `mailserver`) |
| `MAIL_HOSTNAME` | Mail FQDN for DNS/TLS checks (default: `mail.azioncloud.com`) |
| `MAIL_PUBLIC_IP` | Public IP for PTR & RBL verification |
| `COOKIE_SECURE` | Set `true` behind HTTPS (default: `true`) |
| `SESSION_TTL_SECONDS` | Session duration (default: `43200` / 12h) |
| `DMS_TLS_DIR` | Certificate directory inside container (default: `/etc/letsencrypt/live/mail.azioncloud.com`) |
| `ADMIN_DB_PATH` | SQLite database path (default: `/dms/admin-data/admin.db`) |
| `SMTP_RELAY_HOST` | Internal Postfix relay host (default: `172.18.0.2`) |
| `SMTP_RELAY_PORT` | Internal Postfix relay port (default: `25`) |
| `ARCHIVE_MAILBOX` | Hidden BCC archive mailbox (default: `sent-archive@azioncloud.com`) |
| `PUBLIC_URL` | Public dashboard URL included in alerts (default: `https://mail.azioncloud.com`) |

Generate a Compose-safe PBKDF2 password hash:

```bash
python3 -c '
import base64, hashlib, os
pw = "CHANGE_ME"
salt = os.urandom(16)
dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 260000)
h = f"pbkdf2_sha256$260000${base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}"
print(h.replace("$", "$$"))
'
```

## Outbound Sent Archive & Internal Relay Setup

In `docker-data/dms/config/sent-archive.pcre`:

```pcre
/^sent-archive@yourdomain\.com$/    DUNNO
/^.+@(yourdomain\.com)$/            sent-archive@yourdomain.com
```

In `docker-data/dms/config/postfix-main.cf`:

```ini
sender_bcc_maps = pcre:/tmp/docker-mailserver/sent-archive.pcre
mynetworks = 172.18.0.10/32
```

Create the archive account once via `setup email add sent-archive@yourdomain.com <random-password>`, then reload Postfix (`postfix reload`).

## Deployment

1. Create `/opt/azion-mail/admin-ui.env` (`chmod 600`).
2. Create persistent data dir: `mkdir -p /opt/azion-mail/docker-data/admin-ui`.
3. Build & start: `docker compose -f compose.admin-ui.yaml up -d --build`.
4. Reverse-proxy `https://mail.yourdomain.com` to `http://127.0.0.1:8085`.

## Architecture & Security

- **Minimal footprint:** Single multi-stage container (`node:22-alpine` → `python:3.12-slim`), ~50 MB RAM idle, no separate database or web proxy container.
- **Reverse-proxy only:** Binds strictly to `127.0.0.1:8085` (never exposed directly to `0.0.0.0`).
- **Hardened auth:** PBKDF2-SHA256 verification, login rate limiting, and HMAC-SHA256 signed `HttpOnly; SameSite=Strict; Secure` session cookies.
- **Safe execution:** All container commands use allowlisted argument arrays with strict regex validation (zero shell interpolation); email HTML renders inside a sandboxed `<iframe sandbox="">`; Maildir paths are strictly canonicalized against traversal.
