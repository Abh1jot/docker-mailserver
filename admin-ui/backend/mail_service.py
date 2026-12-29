"""Maildir reader, outbound reply SMTP sender, SQLite store, and guaranteed notification engine."""

from __future__ import annotations

import asyncio
import datetime as dt
import email
import email.policy
import email.utils
import json
import os
import re
import smtplib
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from email.message import EmailMessage
from pathlib import Path
from typing import Any

ADMIN_DB_PATH = Path(os.getenv("ADMIN_DB_PATH", "/dms/admin-data/admin.db"))
DMS_DATA_DIR = Path(os.getenv("DMS_DATA_DIR", "/dms/mail-data"))
ARCHIVE_MAILBOX = os.getenv("ARCHIVE_MAILBOX", "sent-archive@azioncloud.com")
SMTP_RELAY_HOST = os.getenv("SMTP_RELAY_HOST", "172.18.0.2")
SMTP_RELAY_PORT = int(os.getenv("SMTP_RELAY_PORT", "25"))
MAIL_HOSTNAME = os.getenv("MAIL_HOSTNAME", "mail.azioncloud.com")
PUBLIC_URL = os.getenv("PUBLIC_URL", "https://mail.azioncloud.com")

FOLDER_MAP = {
    "inbox": "",
    "sent": ".Sent",
    "junk": ".Junk",
    "trash": ".Trash",
    "drafts": ".Drafts",
}

_BACKOFF_SECONDS = [15, 30, 60, 120, 300, 600, 900]
_MAX_ATTEMPTS = 25

_db_lock = threading.Lock()
_stop_event: asyncio.Event | None = None
_watcher_task: asyncio.Task[Any] | None = None


def _connect() -> sqlite3.Connection:
    ADMIN_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(ADMIN_DB_PATH), timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    with _db_lock:
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS support_mailboxes (
                    email TEXT PRIMARY KEY,
                    label TEXT NOT NULL DEFAULT '',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    notify_enabled INTEGER NOT NULL DEFAULT 1,
                    watch_since_ts REAL NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS notification_channels (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    type TEXT NOT NULL,
                    config_json TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS seen_messages (
                    mailbox TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    message_id TEXT NOT NULL DEFAULT '',
                    subject TEXT NOT NULL DEFAULT '',
                    from_addr TEXT NOT NULL DEFAULT '',
                    snippet TEXT NOT NULL DEFAULT '',
                    received_ts REAL NOT NULL,
                    is_read INTEGER NOT NULL DEFAULT 0,
                    replied_at TEXT,
                    PRIMARY KEY (mailbox, filename)
                );

                CREATE TABLE IF NOT EXISTS notification_deliveries (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    channel_id INTEGER NOT NULL,
                    mailbox TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    subject TEXT NOT NULL DEFAULT '',
                    from_addr TEXT NOT NULL DEFAULT '',
                    snippet TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending',
                    attempts INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT NOT NULL DEFAULT '',
                    next_retry_at REAL NOT NULL,
                    created_at TEXT NOT NULL,
                    sent_at TEXT,
                    UNIQUE (channel_id, mailbox, filename)
                );

                CREATE TABLE IF NOT EXISTS reply_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    from_addr TEXT NOT NULL,
                    to_addr TEXT NOT NULL,
                    subject TEXT NOT NULL,
                    in_reply_to TEXT NOT NULL DEFAULT '',
                    body_preview TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL,
                    error TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );
                """
            )
            conn.commit()
        finally:
            conn.close()


# ---------------------------------------------------------------------------
# Maildir helpers (read-only, strictly sandboxed against path traversal)
# ---------------------------------------------------------------------------
def _mailbox_root(addr: str) -> Path | None:
    if "@" not in addr:
        return None
    local, domain = addr.strip().lower().split("@", 1)
    if not local or not domain or "/" in local or "/" in domain or ".." in addr:
        return None
    root = (DMS_DATA_DIR / domain / local).resolve()
    try:
        root.relative_to(DMS_DATA_DIR.resolve())
    except ValueError:
        return None
    return root if root.exists() else None


def _folder_dirs(addr: str, folder: str) -> list[Path]:
    root = _mailbox_root(addr)
    if not root:
        return []
    sub = FOLDER_MAP.get(folder.lower(), "")
    base = root / sub if sub else root
    dirs = [base / "new", base / "cur"]
    return [d for d in dirs if d.exists() and d.is_dir()]


def _safe_message_path(addr: str, folder: str, filename: str) -> Path | None:
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        return None
    for d in _folder_dirs(addr, folder):
        p = (d / filename).resolve()
        try:
            p.relative_to(d.resolve())
        except ValueError:
            continue
        if p.is_file():
            return p
    return None


def _clean_text(raw: str, max_len: int = 240) -> str:
    txt = re.sub(r"<[^>]+>", " ", raw or "")
    txt = re.sub(r"\s+", " ", txt).strip()
    return txt[:max_len]


def _extract_bodies(msg: email.message.EmailMessage) -> tuple[str, str, list[dict[str, Any]]]:
    plain_parts: list[str] = []
    html_parts: list[str] = []
    attachments: list[dict[str, Any]] = []

    if msg.is_multipart():
        idx = 0
        for part in msg.walk():
            if part.is_multipart():
                continue
            disp = str(part.get_content_disposition() or "").lower()
            fname = part.get_filename()
            ctype = part.get_content_type()
            payload = part.get_payload(decode=True) or b""
            if disp == "attachment" or fname:
                attachments.append(
                    {
                        "index": idx,
                        "filename": fname or f"attachment-{idx}",
                        "content_type": ctype,
                        "size": len(payload),
                    }
                )
            elif ctype == "text/plain":
                charset = part.get_content_charset() or "utf-8"
                plain_parts.append(payload.decode(charset, errors="replace"))
            elif ctype == "text/html":
                charset = part.get_content_charset() or "utf-8"
                html_parts.append(payload.decode(charset, errors="replace"))
            idx += 1
    else:
        payload = msg.get_payload(decode=True) or b""
        charset = msg.get_content_charset() or "utf-8"
        text = payload.decode(charset, errors="replace")
        if msg.get_content_type() == "text/html":
            html_parts.append(text)
        else:
            plain_parts.append(text)

    return "\n".join(plain_parts).strip(), "\n".join(html_parts).strip(), attachments


def _parse_header_summary(path: Path, mailbox: str, folder: str) -> dict[str, Any] | None:
    try:
        st = path.stat()
        with path.open("rb") as fh:
            raw = fh.read(65536)
        msg = email.message_from_bytes(raw, policy=email.policy.default)
        date_hdr = msg.get("Date", "")
        ts = st.st_mtime
        if date_hdr:
            try:
                parsed = email.utils.parsedate_to_datetime(date_hdr)
                if parsed is not None:
                    ts = parsed.timestamp()
            except Exception:
                pass
        from_val = str(msg.get("From", ""))
        to_val = str(msg.get("To", ""))
        subj = str(msg.get("Subject", "(no subject)")) or "(no subject)"
        msg_id = str(msg.get("Message-ID", "")).strip()
        is_new_dir = path.parent.name == "new"
        seen_flag = (",S" in path.name or ":2,S" in path.name) if ":2," in path.name else False
        # Lightweight snippet from payload preview
        snippet = ""
        if msg.is_multipart():
            for part in msg.walk():
                if not part.is_multipart() and part.get_content_type() == "text/plain":
                    p = part.get_payload(decode=True)
                    if p:
                        snippet = _clean_text(p.decode(part.get_content_charset() or "utf-8", errors="replace"), 180)
                        break
        else:
            p = msg.get_payload(decode=True)
            if p:
                snippet = _clean_text(p.decode(msg.get_content_charset() or "utf-8", errors="replace"), 180)

        return {
            "mailbox": mailbox,
            "folder": folder,
            "filename": path.name,
            "message_id": msg_id,
            "from": from_val,
            "to": to_val,
            "subject": subj,
            "snippet": snippet,
            "timestamp": ts,
            "date_iso": dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).isoformat(),
            "size": st.st_size,
            "maildir_unread": is_new_dir or not seen_flag,
        }
    except Exception:
        return None


def list_messages(
    mailbox: str,
    folder: str = "inbox",
    query: str = "",
    unread_only: bool = False,
    limit: int = 100,
    all_accounts: list[str] | None = None,
) -> list[dict[str, Any]]:
    # Build source pairs (mailbox, folder)
    sources: list[tuple[str, str]] = []
    if mailbox == "__all_sent__":
        sources.append((ARCHIVE_MAILBOX, "inbox"))
        for acc in all_accounts or []:
            if acc != ARCHIVE_MAILBOX:
                sources.append((acc, "sent"))
    else:
        sources.append((mailbox, folder))

    seen_state: dict[tuple[str, str], tuple[int, str | None]] = {}
    with _db_lock:
        conn = _connect()
        try:
            for row in conn.execute("SELECT mailbox, filename, is_read, replied_at FROM seen_messages"):
                seen_state[(row["mailbox"], row["filename"])] = (int(row["is_read"]), row["replied_at"])
        finally:
            conn.close()

    items: list[dict[str, Any]] = []
    dedup_msg_ids: set[str] = set()
    q_low = query.strip().lower()

    # Collect file stats across sources first and sort newest-first for speed
    candidates: list[tuple[float, str, str, Path]] = []
    for mbox, fldr in sources:
        for d in _folder_dirs(mbox, fldr):
            try:
                for p in d.iterdir():
                    if p.is_file():
                        candidates.append((p.stat().st_mtime, mbox, fldr, p))
            except OSError:
                continue
    candidates.sort(key=lambda x: x[0], reverse=True)

    for _, mbox, fldr, p in candidates:
        summary = _parse_header_summary(p, mbox, fldr)
        if not summary:
            continue
        if mailbox == "__all_sent__":
            mid = summary["message_id"]
            if mid and mid in dedup_msg_ids:
                continue
            if mid:
                dedup_msg_ids.add(mid)
        db_read, replied_at = seen_state.get((mbox, p.name), (0, None))
        is_read = bool(db_read) or (not summary["maildir_unread"] and fldr != "inbox")
        if (mbox, p.name) in seen_state:
            is_read = bool(db_read)
        elif not summary["maildir_unread"]:
            is_read = True
        summary["is_read"] = is_read
        summary["replied_at"] = replied_at

        if unread_only and is_read:
            continue
        if q_low:
            blob = f"{summary['from']} {summary['to']} {summary['subject']} {summary['snippet']} {mbox}".lower()
            if q_low not in blob:
                continue
        items.append(summary)
        if len(items) >= limit:
            break

    items.sort(key=lambda x: x["timestamp"], reverse=True)
    return items


def get_message_detail(mailbox: str, folder: str, filename: str) -> dict[str, Any] | None:
    path = _safe_message_path(mailbox, folder, filename)
    if not path:
        return None
    raw = path.read_bytes()
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    plain_body, html_body, attachments = _extract_bodies(msg)
    summary = _parse_header_summary(path, mailbox, folder) or {}
    return {
        **summary,
        "cc": str(msg.get("Cc", "")),
        "reply_to": str(msg.get("Reply-To", "")),
        "in_reply_to": str(msg.get("In-Reply-To", "")),
        "references": str(msg.get("References", "")),
        "text_body": plain_body,
        "html_body": html_body,
        "attachments": attachments,
    }


def get_attachment_bytes(mailbox: str, folder: str, filename: str, index: int) -> tuple[str, str, bytes] | None:
    path = _safe_message_path(mailbox, folder, filename)
    if not path:
        return None
    msg = email.message_from_bytes(path.read_bytes(), policy=email.policy.default)
    idx = 0
    for part in msg.walk():
        if part.is_multipart():
            continue
        if idx == index:
            fname = part.get_filename() or f"attachment-{idx}"
            ctype = part.get_content_type() or "application/octet-stream"
            return fname, ctype, part.get_payload(decode=True) or b""
        idx += 1
    return None


def mark_message_read(mailbox: str, filename: str, is_read: bool, replied: bool = False) -> None:
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    with _db_lock:
        conn = _connect()
        try:
            row = conn.execute(
                "SELECT 1 FROM seen_messages WHERE mailbox=? AND filename=?",
                (mailbox, filename),
            ).fetchone()
            if row:
                if replied:
                    conn.execute(
                        "UPDATE seen_messages SET is_read=?, replied_at=? WHERE mailbox=? AND filename=?",
                        (1 if is_read else 0, now_iso, mailbox, filename),
                    )
                else:
                    conn.execute(
                        "UPDATE seen_messages SET is_read=? WHERE mailbox=? AND filename=?",
                        (1 if is_read else 0, mailbox, filename),
                    )
            else:
                conn.execute(
                    """
                    INSERT INTO seen_messages (mailbox, filename, message_id, subject, from_addr, snippet, received_ts, is_read, replied_at)
                    VALUES (?, ?, '', '', '', '', ?, ?, ?)
                    """,
                    (mailbox, filename, time.time(), 1 if is_read else 0, now_iso if replied else None),
                )
            conn.commit()
        finally:
            conn.close()


# ---------------------------------------------------------------------------
# SMTP Reply / Alert Sender (relayed via internal docker IP 172.18.0.10)
# ---------------------------------------------------------------------------
def send_smtp_message(
    from_addr: str,
    to_addr: str,
    subject: str,
    text_body: str,
    html_body: str = "",
    in_reply_to: str = "",
    references: str = "",
    log_reply: bool = True,
) -> tuple[bool, str]:
    msg = EmailMessage()
    msg["From"] = from_addr
    msg["To"] = to_addr
    msg["Subject"] = subject
    msg["Date"] = email.utils.formatdate(localtime=True)
    msg["Message-ID"] = email.utils.make_msgid(domain=from_addr.split("@", 1)[1] if "@" in from_addr else MAIL_HOSTNAME)
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
    if references:
        msg["References"] = references
    elif in_reply_to:
        msg["References"] = in_reply_to
    msg.set_content(text_body)
    if html_body:
        msg.add_alternative(html_body, subtype="html")

    ok = False
    err = ""
    try:
        with smtplib.SMTP(SMTP_RELAY_HOST, SMTP_RELAY_PORT, local_hostname=MAIL_HOSTNAME, timeout=15) as smtp:
            smtp.ehlo(MAIL_HOSTNAME)
            smtp.send_message(msg)
        ok = True
    except Exception as exc:
        err = str(exc)

    if log_reply:
        with _db_lock:
            conn = _connect()
            try:
                conn.execute(
                    """
                    INSERT INTO reply_log (from_addr, to_addr, subject, in_reply_to, body_preview, status, error, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        from_addr,
                        to_addr,
                        subject,
                        in_reply_to,
                        text_body[:240],
                        "sent" if ok else "failed",
                        err,
                        dt.datetime.now(dt.timezone.utc).isoformat(),
                    ),
                )
                conn.commit()
            finally:
                conn.close()
    return ok, err


# ---------------------------------------------------------------------------
# Notification Dispatchers (Discord, Telegram, Custom Webhook, Email)
# ---------------------------------------------------------------------------
def _http_post_json(url: str, payload: dict[str, Any], headers: dict[str, str] | None = None) -> None:
    data = json.dumps(payload).encode("utf-8")
    hdrs = {"Content-Type": "application/json", "User-Agent": "AzionCloudMailAdmin/1.0"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=data, headers=hdrs, method="POST")
    with urllib.request.urlopen(req, timeout=12) as resp:
        if resp.status >= 400:
            raise RuntimeError(f"HTTP {resp.status}")


def dispatch_channel(channel: dict[str, Any], payload: dict[str, str]) -> tuple[bool, str]:
    ctype = channel["type"]
    cfg = channel["config"]
    mailbox = payload["mailbox"]
    from_addr = payload["from_addr"]
    subject = payload["subject"]
    snippet = payload["snippet"] or "(no preview)"
    link = f"{PUBLIC_URL}/"

    try:
        if ctype == "discord":
            url = str(cfg.get("webhook_url", "")).strip()
            if not url.startswith(("https://discord.com/api/webhooks/", "https://discordapp.com/api/webhooks/")):
                return False, "Invalid Discord webhook URL"
            _http_post_json(
                url,
                {
                    "username": "AzionCloud Mail Support",
                    "embeds": [
                        {
                            "title": f"New Email → {mailbox}",
                            "url": link,
                            "color": 6513646,
                            "fields": [
                                {"name": "From", "value": from_addr[:256] or "Unknown", "inline": True},
                                {"name": "Subject", "value": subject[:256] or "(no subject)", "inline": False},
                                {"name": "Preview", "value": snippet[:500], "inline": False},
                            ],
                            "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
                        }
                    ],
                },
            )
            return True, ""

        if ctype == "telegram":
            token = str(cfg.get("bot_token", "")).strip()
            chat_id = str(cfg.get("chat_id", "")).strip()
            if not token or not chat_id:
                return False, "Missing Telegram bot_token or chat_id"
            text = (
                f"📩 New Support Email\n"
                f"Mailbox: {mailbox}\n"
                f"From: {from_addr}\n"
                f"Subject: {subject}\n\n"
                f"{snippet[:400]}\n\n"
                f"Open: {link}"
            )
            _http_post_json(
                f"https://api.telegram.org/bot{token}/sendMessage",
                {"chat_id": chat_id, "text": text, "disable_web_page_preview": True},
            )
            return True, ""

        if ctype == "webhook":
            url = str(cfg.get("url", "")).strip()
            if not url.startswith(("https://", "http://")):
                return False, "Invalid webhook URL"
            extra_headers = {}
            secret = str(cfg.get("secret", "")).strip()
            if secret:
                extra_headers["X-Webhook-Secret"] = secret
            _http_post_json(
                url,
                {
                    "event": "support_email_received",
                    "mailbox": mailbox,
                    "from": from_addr,
                    "subject": subject,
                    "snippet": snippet,
                    "url": link,
                    "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
                },
                headers=extra_headers,
            )
            return True, ""

        if ctype == "email":
            to_addr = str(cfg.get("to_email", "")).strip()
            from_alert = str(cfg.get("from_email", "")).strip() or ARCHIVE_MAILBOX
            if "@" not in to_addr:
                return False, "Invalid destination email address"
            ok, err = send_smtp_message(
                from_addr=from_alert,
                to_addr=to_addr,
                subject=f"[Support Alert] {mailbox}: {subject}",
                text_body=(
                    f"New email arrived on support mailbox: {mailbox}\n"
                    f"From: {from_addr}\n"
                    f"Subject: {subject}\n\n"
                    f"Preview:\n{snippet}\n\n"
                    f"Read & reply here: {link}\n"
                ),
                log_reply=False,
            )
            return ok, err

        return False, f"Unsupported channel type: {ctype}"
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:200]
        except Exception:
            pass
        return False, f"HTTP {exc.code}: {body or exc.reason}"
    except Exception as exc:
        return False, str(exc)


# ---------------------------------------------------------------------------
# Guaranteed Support Mailbox Watcher + Retry Queue
# ---------------------------------------------------------------------------
def scan_and_notify_once() -> None:
    now = time.time()
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()

    with _db_lock:
        conn = _connect()
        try:
            mboxes = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM support_mailboxes WHERE enabled=1"
                ).fetchall()
            ]
            channels = [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "type": r["type"],
                    "config": json.loads(r["config_json"]),
                }
                for r in conn.execute(
                    "SELECT * FROM notification_channels WHERE enabled=1"
                ).fetchall()
            ]
        finally:
            conn.close()

    # 1. Scan every enabled support mailbox for unseen incoming emails
    for mb in mboxes:
        addr = mb["email"]
        watch_since = float(mb["watch_since_ts"])
        notify_on = bool(mb["notify_enabled"])
        for d in _folder_dirs(addr, "inbox"):
            try:
                files = [p for p in d.iterdir() if p.is_file()]
            except OSError:
                continue
            for p in files:
                try:
                    mtime = p.stat().st_mtime
                except OSError:
                    continue
                if mtime < watch_since - 5:
                    continue
                with _db_lock:
                    conn = _connect()
                    try:
                        exists = conn.execute(
                            "SELECT 1 FROM seen_messages WHERE mailbox=? AND filename=?",
                            (addr, p.name),
                        ).fetchone()
                    finally:
                        conn.close()
                if exists:
                    continue

                summary = _parse_header_summary(p, addr, "inbox")
                if not summary:
                    continue

                with _db_lock:
                    conn = _connect()
                    try:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO seen_messages
                              (mailbox, filename, message_id, subject, from_addr, snippet, received_ts, is_read)
                            VALUES (?, ?, ?, ?, ?, ?, ?, 0)
                            """,
                            (
                                addr,
                                p.name,
                                summary["message_id"],
                                summary["subject"],
                                summary["from"],
                                summary["snippet"],
                                summary["timestamp"],
                            ),
                        )
                        if notify_on:
                            for ch in channels:
                                conn.execute(
                                    """
                                    INSERT OR IGNORE INTO notification_deliveries
                                      (channel_id, mailbox, filename, subject, from_addr, snippet, status, attempts, last_error, next_retry_at, created_at)
                                    VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, '', ?, ?)
                                    """,
                                    (
                                        ch["id"],
                                        addr,
                                        p.name,
                                        summary["subject"],
                                        summary["from"],
                                        summary["snippet"],
                                        now,
                                        now_iso,
                                    ),
                                )
                        conn.commit()
                    finally:
                        conn.close()

    # 2. Drain pending notifications due for delivery/retry
    ch_map = {c["id"]: c for c in channels}
    with _db_lock:
        conn = _connect()
        try:
            due = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT * FROM notification_deliveries
                    WHERE status='pending' AND next_retry_at <= ?
                    ORDER BY id ASC LIMIT 25
                    """,
                    (now,),
                ).fetchall()
            ]
        finally:
            conn.close()

    for job in due:
        ch = ch_map.get(job["channel_id"])
        if not ch:
            with _db_lock:
                conn = _connect()
                try:
                    conn.execute(
                        "UPDATE notification_deliveries SET status='failed', last_error='Channel disabled or removed' WHERE id=?",
                        (job["id"],),
                    )
                    conn.commit()
                finally:
                    conn.close()
            continue

        ok, err = dispatch_channel(
            ch,
            {
                "mailbox": job["mailbox"],
                "from_addr": job["from_addr"],
                "subject": job["subject"],
                "snippet": job["snippet"],
            },
        )
        attempts = int(job["attempts"]) + 1
        with _db_lock:
            conn = _connect()
            try:
                if ok:
                    conn.execute(
                        "UPDATE notification_deliveries SET status='sent', attempts=?, last_error='', sent_at=? WHERE id=?",
                        (attempts, dt.datetime.now(dt.timezone.utc).isoformat(), job["id"]),
                    )
                elif attempts >= _MAX_ATTEMPTS:
                    conn.execute(
                        "UPDATE notification_deliveries SET status='failed', attempts=?, last_error=? WHERE id=?",
                        (attempts, err[:400], job["id"]),
                    )
                else:
                    delay = _BACKOFF_SECONDS[min(attempts - 1, len(_BACKOFF_SECONDS) - 1)]
                    conn.execute(
                        "UPDATE notification_deliveries SET attempts=?, last_error=?, next_retry_at=? WHERE id=?",
                        (attempts, err[:400], time.time() + delay, job["id"]),
                    )
                conn.commit()
            finally:
                conn.close()


async def _watcher_loop() -> None:
    assert _stop_event is not None
    while not _stop_event.is_set():
        try:
            await asyncio.to_thread(scan_and_notify_once)
        except Exception:
            pass
        try:
            await asyncio.wait_for(_stop_event.wait(), timeout=8.0)
        except asyncio.TimeoutError:
            pass


def start_watcher() -> None:
    global _stop_event, _watcher_task
    init_db()
    _stop_event = asyncio.Event()
    _watcher_task = asyncio.create_task(_watcher_loop())


async def stop_watcher() -> None:
    global _stop_event, _watcher_task
    if _stop_event:
        _stop_event.set()
    if _watcher_task:
        try:
            await asyncio.wait_for(_watcher_task, timeout=5)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# CRUD helpers for Support Mailboxes & Notification Channels
# ---------------------------------------------------------------------------
def get_support_state(all_accounts: list[str]) -> dict[str, Any]:
    with _db_lock:
        conn = _connect()
        try:
            mb_map = {r["email"]: dict(r) for r in conn.execute("SELECT * FROM support_mailboxes").fetchall()}
            channels = []
            for r in conn.execute("SELECT * FROM notification_channels ORDER BY id ASC").fetchall():
                cfg = json.loads(r["config_json"])
                # Mask sensitive tokens in UI list
                masked = dict(cfg)
                if "bot_token" in masked and masked["bot_token"]:
                    masked["bot_token"] = masked["bot_token"][:6] + "•••"
                if "webhook_url" in masked and masked["webhook_url"]:
                    masked["webhook_url"] = masked["webhook_url"][:36] + "•••"
                if "secret" in masked and masked["secret"]:
                    masked["secret"] = "•••"
                channels.append(
                    {
                        "id": r["id"],
                        "name": r["name"],
                        "type": r["type"],
                        "config": masked,
                        "enabled": bool(r["enabled"]),
                        "created_at": r["created_at"],
                    }
                )
            deliveries = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT d.*, c.name AS channel_name, c.type AS channel_type
                    FROM notification_deliveries d
                    LEFT JOIN notification_channels c ON c.id = d.channel_id
                    ORDER BY d.id DESC LIMIT 60
                    """
                ).fetchall()
            ]
            unread_counts: dict[str, int] = {}
            for r in conn.execute(
                "SELECT mailbox, COUNT(*) AS cnt FROM seen_messages WHERE is_read=0 GROUP BY mailbox"
            ).fetchall():
                unread_counts[r["mailbox"]] = int(r["cnt"])
            pending_count = int(
                conn.execute("SELECT COUNT(*) FROM notification_deliveries WHERE status='pending'").fetchone()[0]
            )
            failed_count = int(
                conn.execute("SELECT COUNT(*) FROM notification_deliveries WHERE status='failed'").fetchone()[0]
            )
            replies = [
                dict(r) for r in conn.execute("SELECT * FROM reply_log ORDER BY id DESC LIMIT 30").fetchall()
            ]
        finally:
            conn.close()

    mailboxes = []
    for acc in all_accounts:
        if acc == ARCHIVE_MAILBOX:
            continue
        cfg = mb_map.get(acc)
        mailboxes.append(
            {
                "email": acc,
                "label": cfg["label"] if cfg else "",
                "is_support": bool(cfg and cfg["enabled"]),
                "notify_enabled": bool(cfg and cfg["notify_enabled"]),
                "watch_since_ts": cfg["watch_since_ts"] if cfg else None,
                "unread_count": unread_counts.get(acc, 0),
            }
        )

    return {
        "mailboxes": mailboxes,
        "channels": channels,
        "deliveries": deliveries,
        "pending_count": pending_count,
        "failed_count": failed_count,
        "replies": replies,
    }


def upsert_support_mailbox(email_addr: str, enabled: bool, notify_enabled: bool, label: str = "") -> None:
    now_ts = time.time()
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    with _db_lock:
        conn = _connect()
        try:
            existing = conn.execute(
                "SELECT watch_since_ts FROM support_mailboxes WHERE email=?",
                (email_addr,),
            ).fetchone()
            if existing:
                conn.execute(
                    "UPDATE support_mailboxes SET enabled=?, notify_enabled=?, label=? WHERE email=?",
                    (1 if enabled else 0, 1 if notify_enabled else 0, label.strip()[:60], email_addr),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO support_mailboxes (email, label, enabled, notify_enabled, watch_since_ts, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (email_addr, label.strip()[:60], 1 if enabled else 0, 1 if notify_enabled else 0, now_ts, now_iso),
                )
            conn.commit()
        finally:
            conn.close()


def create_channel(name: str, ctype: str, config: dict[str, Any], enabled: bool = True) -> int:
    with _db_lock:
        conn = _connect()
        try:
            cur = conn.execute(
                "INSERT INTO notification_channels (name, type, config_json, enabled, created_at) VALUES (?, ?, ?, ?, ?)",
                (name.strip()[:60], ctype, json.dumps(config), 1 if enabled else 0, dt.datetime.now(dt.timezone.utc).isoformat()),
            )
            conn.commit()
            return int(cur.lastrowid or 0)
        finally:
            conn.close()


def toggle_channel(channel_id: int, enabled: bool) -> bool:
    with _db_lock:
        conn = _connect()
        try:
            cur = conn.execute("UPDATE notification_channels SET enabled=? WHERE id=?", (1 if enabled else 0, channel_id))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def delete_channel(channel_id: int) -> bool:
    with _db_lock:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM notification_channels WHERE id=?", (channel_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def get_channel_full(channel_id: int) -> dict[str, Any] | None:
    with _db_lock:
        conn = _connect()
        try:
            r = conn.execute("SELECT * FROM notification_channels WHERE id=?", (channel_id,)).fetchone()
            if not r:
                return None
            return {
                "id": r["id"],
                "name": r["name"],
                "type": r["type"],
                "config": json.loads(r["config_json"]),
                "enabled": bool(r["enabled"]),
            }
        finally:
            conn.close()


def retry_delivery_now(delivery_id: int) -> bool:
    with _db_lock:
        conn = _connect()
        try:
            cur = conn.execute(
                "UPDATE notification_deliveries SET status='pending', next_retry_at=? WHERE id=?",
                (time.time(), delivery_id),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def get_alerts_summary() -> dict[str, Any]:
    with _db_lock:
        conn = _connect()
        try:
            unread = int(conn.execute("SELECT COUNT(*) FROM seen_messages WHERE is_read=0").fetchone()[0])
            pending = int(conn.execute("SELECT COUNT(*) FROM notification_deliveries WHERE status='pending'").fetchone()[0])
            failed = int(conn.execute("SELECT COUNT(*) FROM notification_deliveries WHERE status='failed'").fetchone()[0])
            recent = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT mailbox, filename, subject, from_addr, snippet, received_ts
                    FROM seen_messages
                    WHERE is_read=0
                    ORDER BY received_ts DESC LIMIT 10
                    """
                ).fetchall()
            ]
        finally:
            conn.close()
    return {"unread_count": unread, "pending_notifications": pending, "failed_notifications": failed, "recent_unread": recent}
