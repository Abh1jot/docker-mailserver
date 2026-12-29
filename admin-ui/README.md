# Docker Mailserver Admin UI

Lightweight, self-contained Admin Dashboard companion for `docker-mailserver` (no database, no extra web proxy container).

## Features

- **Overview:** Container health, uptime, daemon status grid (`postfix`, `dovecot`, `rspamd`, `fail2ban`, etc.), TLS certificate expiry, daily traffic counters, queue count, Fail2ban ban count, and volume disk usage.
- **Mailboxes:** Create accounts (with password generator), update passwords, set/remove quotas, delete accounts.
- **Aliases:** View, create, and delete virtual aliases (`postfix-virtual.cf`).
- **DKIM & DNS Health:** Live checks for `A`, `PTR`, `MX`, `SPF`, `DMARC`, and `DKIM` across all configured domains, plus copyable DNS TXT records.
- **Security & Fail2ban:** View active jails, banned IPs, whitelisted `ignoreip` entries, manual ban/unban, and top offending IPs/usernames from recent failed SASL logins.
- **Mail Queue:** Inspect queued messages (`postqueue -j`), flush queue, or delete individual queue items.
- **Logs:** Filterable tail viewer for `mail.log` and `rspamd.log`.

## Environment Variables (`admin-ui.env`)

| Variable | Description |
| --- | --- |
| `ADMIN_USERNAME` | Login username (default: `admin`) |
| `ADMIN_PASSWORD_HASH` | PBKDF2-SHA256 hash (`pbkdf2_sha256$<iters>$<salt_b64>$<hash_b64>`) |
| `SESSION_SECRET` | Random 64-hex secret for HMAC-signed HttpOnly session cookies |
| `MAIL_CONTAINER` | Target container name (default: `mailserver`) |
| `MAIL_HOSTNAME` | Mail FQDN for DNS/TLS checks (default: `mail.azioncloud.com`) |
| `MAIL_PUBLIC_IP` | Public IP for PTR verification (auto-detected if omitted) |
| `COOKIE_SECURE` | Set `true` behind HTTPS (default: `true`) |
| `SESSION_TTL_SECONDS` | Session duration (default: `43200` / 12h) |

Generate a password hash:

```bash
python3 -c '
import base64, hashlib, os
pw = "CHANGE_ME"
salt = os.urandom(16)
dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 260000)
print(f"pbkdf2_sha256$260000${base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}")
'
```

## Deployment

1. Create `/opt/azion-mail/admin-ui.env` (mode `600`, never commit to git).
2. Run `docker compose -f compose.admin-ui.yaml up -d --build`.
3. Reverse-proxy `https://mail.azioncloud.com` to `http://127.0.0.1:8085`.

## Security Notes

- Binds to `127.0.0.1:8085` only — expose strictly behind HTTPS reverse proxy.
- All container commands use allowlisted argument arrays with strict regex validation (zero shell interpolation).
- Rate-limited login endpoint with HMAC-SHA256 signed `HttpOnly; SameSite=Strict; Secure` session cookies.
