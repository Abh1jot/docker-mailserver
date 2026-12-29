"""Docker Mailserver Admin UI — FastAPI backend."""

from __future__ import annotations

import base64
import collections
from contextlib import asynccontextmanager
import datetime as dt
import gzip
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import socket
import time
from pathlib import Path
from typing import Any

import dns.resolver
import dns.reversename
import docker
from cryptography import x509
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse, Response as RawResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend import mail_service

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "admin")
ADMIN_PASSWORD_HASH = os.getenv("ADMIN_PASSWORD_HASH", "")
SESSION_SECRET = os.getenv("SESSION_SECRET", "")
MAIL_CONTAINER = os.getenv("MAIL_CONTAINER", "mailserver")
MAIL_HOSTNAME = os.getenv("MAIL_HOSTNAME", "mail.azioncloud.com")
MAIL_PUBLIC_IP = os.getenv("MAIL_PUBLIC_IP", "")
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "true").lower() not in ("0", "false", "no")
SESSION_TTL_SECONDS = int(os.getenv("SESSION_TTL_SECONDS", "43200"))

DMS_CONFIG_DIR = Path(os.getenv("DMS_CONFIG_DIR", "/dms/config"))
DMS_LOGS_DIR = Path(os.getenv("DMS_LOGS_DIR", "/dms/logs"))
DMS_DATA_DIR = Path(os.getenv("DMS_DATA_DIR", "/dms/mail-data"))
DMS_TLS_DIR = Path(os.getenv("DMS_TLS_DIR", "/dms/tls"))
STATIC_DIR = Path(os.getenv("STATIC_DIR", "/app/static"))

COOKIE_NAME = "dms_admin_session"

EMAIL_RE = re.compile(r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$")
DOMAIN_RE = re.compile(r"^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$")
QUOTA_RE = re.compile(r"^(?:0|\d+[KMGTP])$")
QUEUE_ID_RE = re.compile(r"^[A-F0-9]{6,20}$")
JAIL_RE = re.compile(r"^[a-zA-Z0-9_-]{1,32}$")
SELECTOR_RE = re.compile(r"^[a-zA-Z0-9_-]{1,32}$")

ALLOWED_JAILS = {"custom", "dovecot", "postfix"}
LOG_FILES = {
    "mail": "mail.log",
    "rspamd": "rspamd.log",
}

if not SESSION_SECRET:
    SESSION_SECRET = secrets.token_hex(32)

# Sliding window login rate limit: max 8 attempts per 5 minutes per IP
_LOGIN_ATTEMPTS: dict[str, list[float]] = collections.defaultdict(list)
_RATE_WINDOW = 300
_RATE_MAX = 8

@asynccontextmanager
async def lifespan(_app: FastAPI):
    mail_service.start_watcher()
    try:
        yield
    finally:
        await mail_service.stop_watcher()


app = FastAPI(title="AzionCloud Mail Admin", version="1.1.0", docs_url=None, redoc_url=None, lifespan=lifespan)


# ---------------------------------------------------------------------------
# Security & Session helpers
# ---------------------------------------------------------------------------
def _verify_password(plain: str, encoded: str) -> bool:
    if not encoded:
        return False
    try:
        algo, iters_s, salt_b64, dk_b64 = encoded.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        iters = int(iters_s)
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
        actual = hashlib.pbkdf2_hmac("sha256", plain.encode("utf-8"), salt, iters)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _sign_session(username: str) -> str:
    payload = json.dumps(
        {"u": username, "exp": int(time.time()) + SESSION_TTL_SECONDS},
        separators=(",", ":"),
    ).encode("utf-8")
    p_b64 = base64.urlsafe_b64encode(payload).rstrip(b"=").decode("ascii")
    sig = hmac.new(SESSION_SECRET.encode("utf-8"), p_b64.encode("ascii"), hashlib.sha256).digest()
    s_b64 = base64.urlsafe_b64encode(sig).rstrip(b"=").decode("ascii")
    return f"{p_b64}.{s_b64}"


def _verify_session(token: str | None) -> str | None:
    if not token or "." not in token:
        return None
    p_b64, s_b64 = token.split(".", 1)
    expected_sig = hmac.new(
        SESSION_SECRET.encode("utf-8"), p_b64.encode("ascii"), hashlib.sha256
    ).digest()
    expected_b64 = base64.urlsafe_b64encode(expected_sig).rstrip(b"=").decode("ascii")
    if not hmac.compare_digest(s_b64, expected_b64):
        return None
    try:
        pad = "=" * (-len(p_b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(p_b64 + pad).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        return str(data.get("u", ""))
    except Exception:
        return None


def _client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _check_rate_limit(ip: str) -> None:
    now = time.time()
    recent = [t for t in _LOGIN_ATTEMPTS[ip] if now - t < _RATE_WINDOW]
    _LOGIN_ATTEMPTS[ip] = recent
    if len(recent) >= _RATE_MAX:
        raise HTTPException(status_code=429, detail="Too many login attempts. Try again in 5 minutes.")


def require_auth(request: Request) -> str:
    user = _verify_session(request.cookies.get(COOKIE_NAME))
    if not user:
        raise HTTPException(status_code=401, detail="Authentication required")
    return user


# ---------------------------------------------------------------------------
# Docker & Mailserver helpers (NO shell interpolation)
# ---------------------------------------------------------------------------
_docker_client: docker.DockerClient | None = None


def _get_docker() -> docker.DockerClient:
    global _docker_client
    if _docker_client is None:
        _docker_client = docker.from_env()
    return _docker_client


def _get_container():
    try:
        return _get_docker().containers.get(MAIL_CONTAINER)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Cannot access container '{MAIL_CONTAINER}': {exc}")


def _exec(cmd: list[str], timeout_note: str = "") -> tuple[int, str]:
    c = _get_container()
    res = c.exec_run(cmd, demux=False)
    output = (res.output or b"").decode("utf-8", errors="replace")
    return int(res.exit_code or 0), output


def _dir_size_bytes(path: Path) -> int:
    total = 0
    if not path.exists():
        return 0
    for root, _, files in os.walk(path):
        for f in files:
            try:
                total += (Path(root) / f).stat().st_size
            except OSError:
                pass
    return total


def _fmt_bytes(num: int) -> str:
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(num) < 1024:
            return f"{num:.1f} {unit}" if unit != "B" else f"{num} B"
        num /= 1024  # type: ignore[assignment]
    return f"{num:.1f} PB"


def _tail_lines(path: Path, lines: int) -> list[str]:
    if not path.exists():
        return []
    dq: collections.deque[str] = collections.deque(maxlen=lines)
    with path.open("r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            dq.append(line.rstrip("\r\n"))
    return list(dq)


def _read_tls_info() -> dict[str, Any]:
    cert_path = DMS_TLS_DIR / "fullchain.pem"
    if not cert_path.exists():
        return {"present": False}
    try:
        cert = x509.load_pem_x509_certificate(cert_path.read_bytes())
        not_after = cert.not_valid_after_utc
        not_before = cert.not_valid_before_utc
        days_left = (not_after - dt.datetime.now(dt.timezone.utc)).days
        return {
            "present": True,
            "subject": cert.subject.rfc4514_string(),
            "issuer": cert.issuer.rfc4514_string(),
            "not_before": not_before.isoformat(),
            "not_after": not_after.isoformat(),
            "days_remaining": days_left,
        }
    except Exception as exc:
        return {"present": False, "error": str(exc)}


def _parse_mail_stats() -> dict[str, Any]:
    today_prefix = dt.datetime.now().strftime("%Y-%m-%d")
    stats = {
        "sent_today": 0,
        "bounced_today": 0,
        "deferred_today": 0,
        "inbound_today": 0,
        "auth_failed_today": 0,
        "top_offenders": [],
    }
    log_path = DMS_LOGS_DIR / "mail.log"
    if not log_path.exists():
        return stats
    offenders: collections.Counter[str] = collections.Counter()
    offender_users: dict[str, set[str]] = collections.defaultdict(set)
    # Scan last 12000 lines for fast overview response
    for line in _tail_lines(log_path, 12000):
        is_today = line.startswith(today_prefix)
        if not is_today:
            continue
        if "status=sent" in line:
            stats["sent_today"] += 1
        elif "status=bounced" in line:
            stats["bounced_today"] += 1
        elif "status=deferred" in line:
            stats["deferred_today"] += 1
        elif "dovecot: lmtp(" in line and "stored mail into mailbox" in line:
            stats["inbound_today"] += 1
        if "SASL" in line and "authentication failed" in line:
            stats["auth_failed_today"] += 1
            m_ip = re.search(r"\[([0-9a-fA-F:.]+)\]", line)
            m_u = re.search(r"sasl_username=([^\s,]+)", line)
            if m_ip:
                ip = m_ip.group(1)
                offenders[ip] += 1
                if m_u:
                    offender_users[ip].add(m_u.group(1))
    stats["top_offenders"] = [
        {"ip": ip, "attempts": cnt, "usernames": sorted(offender_users[ip])[:5]}
        for ip, cnt in offenders.most_common(10)
    ]
    return stats


def _list_accounts_internal() -> list[dict[str, str]]:
    rc, out = _exec(["setup", "email", "list"])
    accounts: list[dict[str, str]] = []
    if rc != 0:
        return accounts
    for line in out.splitlines():
        m = re.match(r"^\*\s+(\S+@\S+)\s+\(\s*([^/]+?)\s*/\s*([^)]+?)\s*\)\s+\[([^\]]+)\]", line.strip())
        if m:
            email = m.group(1)
            domain = email.split("@", 1)[1] if "@" in email else ""
            accounts.append(
                {
                    "email": email,
                    "domain": domain,
                    "used": m.group(2).strip(),
                    "quota": m.group(3).strip(),
                    "percent": m.group(4).strip(),
                }
            )
    return accounts


def _list_services_internal() -> list[dict[str, str]]:
    _, out = _exec(["supervisorctl", "status"])
    services: list[dict[str, str]] = []
    for line in out.splitlines():
        parts = line.split(None, 2)
        if len(parts) >= 2:
            services.append(
                {
                    "name": parts[0],
                    "state": parts[1],
                    "detail": parts[2] if len(parts) > 2 else "",
                }
            )
    return services


def _list_queue_internal() -> list[dict[str, Any]]:
    _, out = _exec(["postqueue", "-j"])
    items: list[dict[str, Any]] = []
    for line in out.splitlines():
        line = line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            obj = json.loads(line)
            items.append(
                {
                    "queue_id": obj.get("queue_id", ""),
                    "queue_name": obj.get("queue_name", ""),
                    "arrival_time": obj.get("arrival_time", 0),
                    "message_size": obj.get("message_size", 0),
                    "sender": obj.get("sender", ""),
                    "recipients": obj.get("recipients", []),
                }
            )
        except Exception:
            pass
    return items


def _parse_fail2ban_jail(jail: str) -> dict[str, Any]:
    _, out = _exec(["fail2ban-client", "status", jail])
    _, ignore_out = _exec(["fail2ban-client", "get", jail, "ignoreip"])
    cur_failed = total_failed = cur_banned = total_banned = 0
    banned_ips: list[str] = []
    for line in out.splitlines():
        s = line.strip()
        if "Currently failed:" in s:
            cur_failed = int(s.split(":", 1)[1].strip() or 0)
        elif "Total failed:" in s:
            total_failed = int(s.split(":", 1)[1].strip() or 0)
        elif "Currently banned:" in s:
            cur_banned = int(s.split(":", 1)[1].strip() or 0)
        elif "Total banned:" in s:
            total_banned = int(s.split(":", 1)[1].strip() or 0)
        elif "Banned IP list:" in s:
            raw = s.split(":", 1)[1].strip()
            banned_ips = raw.split() if raw else []
    ignore_ips = re.findall(r"[`|\-]+\s+([0-9a-fA-F:./]+)", ignore_out)
    return {
        "name": jail,
        "currently_failed": cur_failed,
        "total_failed": total_failed,
        "currently_banned": cur_banned,
        "total_banned": total_banned,
        "banned_ips": banned_ips,
        "ignore_ips": ignore_ips,
    }


def _dns_query(qtype: str, name: str) -> list[str]:
    # Query public DNS directly so Docker internal DNS (127.0.0.11) does not
    # return container IPs (e.g. 172.18.0.2) for MAIL_HOSTNAME.
    resolver = dns.resolver.Resolver(configure=False)
    resolver.nameservers = ["1.1.1.1", "8.8.8.8"]
    resolver.lifetime = 4.0
    resolver.timeout = 2.0
    try:
        answers = resolver.resolve(name, qtype)
        return [str(r).strip('"').replace('" "', "") for r in answers]
    except Exception:
        return []


def _local_dkim_txt(domain: str, selector: str = "mail") -> str | None:
    candidates = [
        DMS_CONFIG_DIR / "rspamd" / "dkim" / f"rsa-2048-{selector}-{domain}.public.txt",
        DMS_CONFIG_DIR / "opendkim" / "keys" / domain / f"{selector}.txt",
    ]
    for p in candidates:
        if p.exists():
            txt = p.read_text(encoding="utf-8", errors="replace")
            m = re.findall(r'"([^"]+)"', txt)
            if m:
                return "".join(m)
            return txt.strip()
    return None


def _normalize_dkim(val: str | None) -> str:
    if not val:
        return ""
    return re.sub(r"\s+", "", val.replace('"', ""))


# ---------------------------------------------------------------------------
# Request schemas
# ---------------------------------------------------------------------------
class LoginReq(BaseModel):
    username: str
    password: str


class CreateAccountReq(BaseModel):
    email: str
    password: str = Field(min_length=8, max_length=128)
    quota: str | None = None


class UpdatePasswordReq(BaseModel):
    password: str = Field(min_length=8, max_length=128)


class QuotaReq(BaseModel):
    quota: str


class AliasReq(BaseModel):
    alias: str
    recipient: str


class Fail2banActionReq(BaseModel):
    jail: str = "custom"
    ip: str


class DkimGenReq(BaseModel):
    domain: str
    selector: str = "mail"


class RateLimitsUpdateReq(BaseModel):
    smtpd_client_message_rate_limit: int = Field(ge=0, le=100000)
    smtpd_client_connection_rate_limit: int = Field(ge=0, le=100000)
    smtpd_client_recipient_rate_limit: int = Field(ge=0, le=100000)
    smtpd_client_connection_count_limit: int = Field(ge=1, le=1000)
    smtpd_recipient_limit: int = Field(ge=1, le=10000)
    default_destination_concurrency_limit: int = Field(ge=1, le=200)
    default_destination_rate_delay_seconds: int = Field(ge=0, le=300)
    message_size_limit_mb: int = Field(ge=1, le=100)


# ---------------------------------------------------------------------------
# Auth & Health endpoints
# ---------------------------------------------------------------------------
@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/auth/me")
def auth_me(request: Request) -> dict[str, Any]:
    user = _verify_session(request.cookies.get(COOKIE_NAME))
    if not user:
        return {"authenticated": False}
    return {"authenticated": True, "username": user}


@app.post("/api/auth/login")
def auth_login(body: LoginReq, request: Request, response: Response) -> dict[str, Any]:
    ip = _client_ip(request)
    _check_rate_limit(ip)
    if not ADMIN_PASSWORD_HASH:
        raise HTTPException(status_code=500, detail="ADMIN_PASSWORD_HASH is not configured")
    user_ok = hmac.compare_digest(body.username.strip(), ADMIN_USERNAME)
    pass_ok = _verify_password(body.password, ADMIN_PASSWORD_HASH)
    if not (user_ok and pass_ok):
        _LOGIN_ATTEMPTS[ip].append(time.time())
        raise HTTPException(status_code=401, detail="Invalid username or password")
    _LOGIN_ATTEMPTS.pop(ip, None)
    token = _sign_session(ADMIN_USERNAME)
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="strict",
        path="/",
    )
    return {"authenticated": True, "username": ADMIN_USERNAME}


@app.post("/api/auth/logout")
def auth_logout(response: Response) -> dict[str, bool]:
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Overview
# ---------------------------------------------------------------------------
@app.get("/api/overview")
def overview(_: str = Depends(require_auth)) -> dict[str, Any]:
    c = _get_container()
    c.reload()
    state = c.attrs.get("State", {})
    health_status = (state.get("Health") or {}).get("Status", state.get("Status", "unknown"))
    services = _list_services_internal()
    accounts = _list_accounts_internal()
    queue = _list_queue_internal()
    stats = _parse_mail_stats()
    tls = _read_tls_info()

    _, f2b_out = _exec(["fail2ban-client", "status"])
    jails: list[str] = []
    for line in f2b_out.splitlines():
        if "Jail list:" in line:
            jails = [j.strip() for j in line.split(":", 1)[1].split(",") if j.strip()]
    total_banned = 0
    for j in jails:
        if j in ALLOWED_JAILS:
            total_banned += _parse_fail2ban_jail(j)["currently_banned"]

    env_list = c.attrs.get("Config", {}).get("Env", [])
    dms_version = next((e.split("=", 1)[1] for e in env_list if e.startswith("DMS_RELEASE=")), "unknown")

    return {
        "hostname": MAIL_HOSTNAME,
        "container": {
            "name": MAIL_CONTAINER,
            "status": state.get("Status", "unknown"),
            "health": health_status,
            "started_at": state.get("StartedAt", ""),
            "dms_version": dms_version,
        },
        "services": services,
        "counts": {
            "accounts": len(accounts),
            "domains": len({a["domain"] for a in accounts if a["domain"]}),
            "queue": len(queue),
            "banned_ips": total_banned,
        },
        "stats": stats,
        "tls": tls,
        "storage": {
            "mail_data": _fmt_bytes(_dir_size_bytes(DMS_DATA_DIR)),
            "logs": _fmt_bytes(_dir_size_bytes(DMS_LOGS_DIR)),
            "config": _fmt_bytes(_dir_size_bytes(DMS_CONFIG_DIR)),
        },
    }


# ---------------------------------------------------------------------------
# Accounts & Quotas
# ---------------------------------------------------------------------------
@app.get("/api/accounts")
def list_accounts(_: str = Depends(require_auth)) -> dict[str, Any]:
    accounts = [a for a in _list_accounts_internal() if a["email"] != mail_service.ARCHIVE_MAILBOX]
    return {"accounts": accounts}


@app.post("/api/accounts")
def create_account(body: CreateAccountReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid email address")
    if body.quota and not QUOTA_RE.match(body.quota.strip().upper()):
        raise HTTPException(status_code=400, detail="Quota must be 0 or like 500M / 2G")
    rc, out = _exec(["setup", "email", "add", email, body.password])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to create account")
    if body.quota:
        q = body.quota.strip().upper()
        qrc, qout = _exec(["setup", "quota", "set", email, q])
        if qrc != 0:
            return {"ok": True, "email": email, "warning": qout.strip()}
    return {"ok": True, "email": email}


@app.put("/api/accounts/{email}/password")
def update_account_password(email: str, body: UpdatePasswordReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    email = email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid email address")
    rc, out = _exec(["setup", "email", "update", email, body.password])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to update password")
    return {"ok": True}


@app.put("/api/accounts/{email}/quota")
def set_account_quota(email: str, body: QuotaReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    email = email.strip().lower()
    q = body.quota.strip().upper()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid email address")
    if q in ("", "UNLIMITED", "NONE", "~"):
        rc, out = _exec(["setup", "quota", "del", email])
    else:
        if not QUOTA_RE.match(q):
            raise HTTPException(status_code=400, detail="Quota must be like 500M, 2G, or 0")
        rc, out = _exec(["setup", "quota", "set", email, q])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to update quota")
    return {"ok": True}


@app.delete("/api/accounts/{email}")
def delete_account(email: str, _: str = Depends(require_auth)) -> dict[str, Any]:
    email = email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Invalid email address")
    rc, out = _exec(["setup", "email", "del", "-y", email])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to delete account")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Aliases
# ---------------------------------------------------------------------------
@app.get("/api/aliases")
def list_aliases(_: str = Depends(require_auth)) -> dict[str, Any]:
    vf = DMS_CONFIG_DIR / "postfix-virtual.cf"
    aliases: list[dict[str, str]] = []
    if vf.exists():
        for line in vf.read_text(encoding="utf-8", errors="replace").splitlines():
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            parts = s.split(None, 1)
            if len(parts) == 2:
                aliases.append({"alias": parts[0], "recipient": parts[1]})
    return {"aliases": aliases}


@app.post("/api/aliases")
def create_alias(body: AliasReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    alias = body.alias.strip().lower()
    recipient = body.recipient.strip().lower()
    if not (EMAIL_RE.match(alias) or (alias.startswith("@") and DOMAIN_RE.match(alias[1:]))):
        raise HTTPException(status_code=400, detail="Invalid alias address")
    if not EMAIL_RE.match(recipient):
        raise HTTPException(status_code=400, detail="Invalid recipient email")
    rc, out = _exec(["setup", "alias", "add", alias, recipient])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to create alias")
    return {"ok": True}


@app.delete("/api/aliases")
def delete_alias(alias: str = Query(...), recipient: str = Query(...), _: str = Depends(require_auth)) -> dict[str, Any]:
    alias = alias.strip().lower()
    recipient = recipient.strip().lower()
    if not (EMAIL_RE.match(alias) or (alias.startswith("@") and DOMAIN_RE.match(alias[1:]))):
        raise HTTPException(status_code=400, detail="Invalid alias address")
    if not EMAIL_RE.match(recipient):
        raise HTTPException(status_code=400, detail="Invalid recipient email")
    rc, out = _exec(["setup", "alias", "del", alias, recipient])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to delete alias")
    return {"ok": True}


# ---------------------------------------------------------------------------
# DNS & DKIM
# ---------------------------------------------------------------------------
@app.get("/api/dns")
def dns_health(_: str = Depends(require_auth)) -> dict[str, Any]:
    accounts = _list_accounts_internal()
    domains = sorted({a["domain"] for a in accounts if a["domain"]})
    # Include any domain present in rspamd dkim dir
    dkim_dir = DMS_CONFIG_DIR / "rspamd" / "dkim"
    if dkim_dir.exists():
        for f in dkim_dir.glob("*.private.txt"):
            m = re.match(r"^(?:rsa|ed25519)-\d+-[^-]+-(.+)\.private\.txt$", f.name)
            if m and DOMAIN_RE.match(m.group(1)):
                if m.group(1) not in domains:
                    domains.append(m.group(1))
        domains = sorted(set(domains))

    a_records = _dns_query("A", MAIL_HOSTNAME)
    target_ip = MAIL_PUBLIC_IP or (a_records[0] if a_records else "")
    ptr_records: list[str] = []
    if target_ip:
        try:
            rev = dns.reversename.from_address(target_ip)
            ptr_records = [r.rstrip(".") for r in _dns_query("PTR", str(rev))]
        except Exception:
            try:
                ptr_records = [socket.gethostbyaddr(target_ip)[0]]
            except Exception:
                pass

    results: list[dict[str, Any]] = []
    for d in domains:
        mx = _dns_query("MX", d)
        txt = _dns_query("TXT", d)
        spf = [t for t in txt if t.lower().startswith("v=spf1")]
        dmarc = _dns_query("TXT", f"_dmarc.{d}")
        dkim_dns = _dns_query("TXT", f"mail._domainkey.{d}")
        dkim_local = _local_dkim_txt(d, "mail")
        dkim_match = False
        if dkim_dns and dkim_local:
            dkim_match = _normalize_dkim(dkim_local) in [_normalize_dkim(x) for x in dkim_dns]
        results.append(
            {
                "domain": d,
                "mx": mx,
                "mx_ok": any(MAIL_HOSTNAME.lower() in m.lower() for m in mx),
                "spf": spf[0] if spf else "",
                "spf_ok": bool(spf),
                "dmarc": dmarc[0] if dmarc else "",
                "dmarc_ok": any("v=dmarc1" in x.lower() for x in dmarc),
                "dkim_dns": dkim_dns[0] if dkim_dns else "",
                "dkim_local": dkim_local or "",
                "dkim_ok": dkim_match,
                "selector": "mail",
            }
        )

    return {
        "mail_hostname": MAIL_HOSTNAME,
        "a_records": a_records,
        "public_ip": target_ip,
        "ptr_records": ptr_records,
        "ptr_ok": any(MAIL_HOSTNAME.lower() == p.lower() for p in ptr_records),
        "domains": results,
    }


@app.post("/api/dkim/generate")
def generate_dkim(body: DkimGenReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    domain = body.domain.strip().lower()
    selector = body.selector.strip()
    if not DOMAIN_RE.match(domain):
        raise HTTPException(status_code=400, detail="Invalid domain name")
    if not SELECTOR_RE.match(selector):
        raise HTTPException(status_code=400, detail="Invalid DKIM selector")
    dkim_dir = DMS_CONFIG_DIR / "rspamd" / "dkim"
    dkim_dir.mkdir(parents=True, exist_ok=True)
    priv_name = f"rsa-2048-{selector}-{domain}.private.txt"
    pub_name = f"rsa-2048-{selector}-{domain}.public.txt"
    priv_path = dkim_dir / priv_name
    pub_path = dkim_dir / pub_name
    if priv_path.exists():
        raise HTTPException(status_code=409, detail=f"DKIM key already exists for {domain} ({selector})")

    rc, out = _exec(
        [
            "rspamadm",
            "dkim_keygen",
            "-b",
            "2048",
            "-s",
            selector,
            "-d",
            domain,
            "-k",
            f"/tmp/docker-mailserver/rspamd/dkim/{priv_name}",
        ]
    )
    if rc != 0:
        raise HTTPException(status_code=500, detail=out.strip() or "Failed to generate DKIM key")
    pub_path.write_text(out.strip() + "\n", encoding="utf-8")
    _exec(["chown", "112:114", f"/tmp/docker-mailserver/rspamd/dkim/{priv_name}"])
    _exec(["chmod", "640", f"/tmp/docker-mailserver/rspamd/dkim/{priv_name}"])

    # Append domain block to override.d/dkim_signing.conf if not already present
    conf_path = DMS_CONFIG_DIR / "rspamd" / "override.d" / "dkim_signing.conf"
    if conf_path.exists():
        conf_txt = conf_path.read_text(encoding="utf-8", errors="replace")
        if f"{domain} {{" not in conf_txt:
            snippet = (
                f"\n  {domain} {{\n"
                f'    path = "/tmp/docker-mailserver/rspamd/dkim/{priv_name}";\n'
                f'    selector = "{selector}";\n'
                f"  }}\n"
            )
            idx = conf_txt.rfind("}")
            if idx != -1:
                new_conf = conf_txt[:idx] + snippet + conf_txt[idx:]
                conf_path.write_text(new_conf, encoding="utf-8")
                _exec(["cp", "/tmp/docker-mailserver/rspamd/override.d/dkim_signing.conf", "/etc/rspamd/override.d/dkim_signing.conf"])
                _exec(["supervisorctl", "restart", "rspamd"])

    return {"ok": True, "domain": domain, "selector": selector, "dns_record": out.strip()}


# ---------------------------------------------------------------------------
# Fail2ban / Security
# ---------------------------------------------------------------------------
@app.get("/api/fail2ban")
def fail2ban_status(_: str = Depends(require_auth)) -> dict[str, Any]:
    _, out = _exec(["fail2ban-client", "status"])
    jails_found: list[str] = []
    for line in out.splitlines():
        if "Jail list:" in line:
            jails_found = [j.strip() for j in line.split(":", 1)[1].split(",") if j.strip()]
    jails = [_parse_fail2ban_jail(j) for j in jails_found if JAIL_RE.match(j)]
    stats = _parse_mail_stats()
    return {
        "running": bool(jails_found),
        "jails": jails,
        "auth_failed_today": stats["auth_failed_today"],
        "top_offenders": stats["top_offenders"],
    }


@app.post("/api/fail2ban/ban")
def fail2ban_ban(body: Fail2banActionReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    if body.jail not in ALLOWED_JAILS:
        raise HTTPException(status_code=400, detail="Unsupported jail")
    try:
        ip = str(ipaddress.ip_address(body.ip.strip()))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid IP address")
    rc, out = _exec(["fail2ban-client", "set", body.jail, "banip", ip])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to ban IP")
    return {"ok": True, "ip": ip, "jail": body.jail}


@app.post("/api/fail2ban/unban")
def fail2ban_unban(body: Fail2banActionReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    if body.jail not in ALLOWED_JAILS:
        raise HTTPException(status_code=400, detail="Unsupported jail")
    try:
        ip = str(ipaddress.ip_address(body.ip.strip()))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid IP address")
    rc, out = _exec(["fail2ban-client", "set", body.jail, "unbanip", ip])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to unban IP")
    return {"ok": True, "ip": ip, "jail": body.jail}


# ---------------------------------------------------------------------------
# Mail Queue
# ---------------------------------------------------------------------------
@app.get("/api/queue")
def get_queue(_: str = Depends(require_auth)) -> dict[str, Any]:
    return {"items": _list_queue_internal()}


@app.post("/api/queue/flush")
def flush_queue(_: str = Depends(require_auth)) -> dict[str, Any]:
    rc, out = _exec(["postqueue", "-f"])
    if rc != 0:
        raise HTTPException(status_code=500, detail=out.strip() or "Failed to flush queue")
    return {"ok": True}


@app.post("/api/queue/{queue_id}/retry")
def retry_queue_item(queue_id: str, _: str = Depends(require_auth)) -> dict[str, Any]:
    qid = queue_id.strip().upper()
    if not QUEUE_ID_RE.match(qid):
        raise HTTPException(status_code=400, detail="Invalid queue ID")
    rc, out = _exec(["postqueue", "-i", qid])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to retry queue item")
    return {"ok": True, "queue_id": qid}


@app.delete("/api/queue/{queue_id}")
def delete_queue_item(queue_id: str, _: str = Depends(require_auth)) -> dict[str, Any]:
    qid = queue_id.strip().upper()
    if not QUEUE_ID_RE.match(qid):
        raise HTTPException(status_code=400, detail="Invalid queue ID")
    rc, out = _exec(["postsuper", "-d", qid])
    if rc != 0:
        raise HTTPException(status_code=400, detail=out.strip() or "Failed to delete queue item")
    return {"ok": True, "queue_id": qid}


# ---------------------------------------------------------------------------
# Sent Mail Logs (correlated by Postfix queue ID)
# ---------------------------------------------------------------------------
def _iter_mail_log_lines(include_archived: bool = False):
    candidates: list[Path] = []
    if include_archived:
        for name in ("mail.log.4.gz", "mail.log.3.gz", "mail.log.2.gz"):
            p = DMS_LOGS_DIR / name
            if p.exists():
                candidates.append(p)
    for name in ("mail.log.1", "mail.log"):
        p = DMS_LOGS_DIR / name
        if p.exists():
            candidates.append(p)
    for p in candidates:
        try:
            if p.suffix == ".gz":
                with gzip.open(p, "rt", encoding="utf-8", errors="replace") as fh:
                    for line in fh:
                        yield line
            else:
                with p.open("r", encoding="utf-8", errors="replace") as fh:
                    for line in fh:
                        yield line
        except OSError:
            continue


_RE_TS = re.compile(r"^(\S+)")
_RE_SASL = re.compile(r":\s+([A-F0-9]{6,20}):\s+client=[^[]*\[([^\]]+)\].*sasl_username=([^\s,]+)")
_RE_QMGR_FROM = re.compile(r"postfix/qmgr\[\d+\]:\s+([A-F0-9]{6,20}):\s+from=<([^>]*)>,\s+size=(\d+)")
_RE_SMTP_DELIVERY = re.compile(
    r"postfix/smtp\[\d+\]:\s+([A-F0-9]{6,20}):\s+to=<([^>]*)>,\s+relay=([^,]+),\s+delay=([^,]+),.*?dsn=([^,]+),\s+status=(sent|deferred|bounced)\s+\((.+)\)\s*$"
)


@app.get("/api/sent-logs")
def get_sent_logs(
    sender: str = Query(""),
    status: str = Query("all"),
    q: str = Query("", max_length=120),
    limit: int = Query(250, ge=20, le=1000),
    include_archived: bool = Query(False),
    _: str = Depends(require_auth),
) -> dict[str, Any]:
    meta: dict[str, dict[str, Any]] = {}
    all_events: list[dict[str, Any]] = []

    for raw in _iter_mail_log_lines(include_archived=include_archived):
        if "postfix/" not in raw:
            continue
        m_sasl = _RE_SASL.search(raw)
        if m_sasl:
            qid, cip, suser = m_sasl.group(1), m_sasl.group(2), m_sasl.group(3)
            entry = meta.setdefault(qid, {})
            entry["sasl_user"] = suser
            entry["client_ip"] = cip
            continue
        m_from = _RE_QMGR_FROM.search(raw)
        if m_from:
            qid, frm, sz = m_from.group(1), m_from.group(2), int(m_from.group(3))
            entry = meta.setdefault(qid, {})
            entry["from"] = frm
            entry["size"] = sz
            continue
        m_smtp = _RE_SMTP_DELIVERY.search(raw)
        if m_smtp:
            qid = m_smtp.group(1)
            m_ts = _RE_TS.match(raw)
            info = meta.get(qid, {})
            sender_addr = info.get("sasl_user") or info.get("from") or "<mailer-daemon>"
            all_events.append(
                {
                    "timestamp": m_ts.group(1) if m_ts else "",
                    "queue_id": qid,
                    "sender": sender_addr,
                    "from_header": info.get("from", ""),
                    "sasl_user": info.get("sasl_user", ""),
                    "client_ip": info.get("client_ip", ""),
                    "recipient": m_smtp.group(2),
                    "relay": m_smtp.group(3),
                    "delay": m_smtp.group(4),
                    "dsn": m_smtp.group(5),
                    "status": m_smtp.group(6),
                    "response": m_smtp.group(7),
                    "size": info.get("size", 0),
                }
            )

    # Newest first
    all_events.reverse()

    # Build per-sender summary across ALL matched log events before UI filter
    by_sender_map: dict[str, dict[str, Any]] = {}
    totals = {"total": 0, "sent": 0, "deferred": 0, "bounced": 0}
    for ev in all_events:
        totals["total"] += 1
        totals[ev["status"]] += 1
        s = ev["sender"]
        row = by_sender_map.setdefault(s, {"sender": s, "total": 0, "sent": 0, "deferred": 0, "bounced": 0})
        row["total"] += 1
        row[ev["status"]] += 1

    by_sender = sorted(by_sender_map.values(), key=lambda r: r["total"], reverse=True)

    # Filter for table display
    s_filter = sender.strip().lower()
    st_filter = status.strip().lower()
    q_filter = q.strip().lower()

    filtered: list[dict[str, Any]] = []
    for ev in all_events:
        if s_filter and ev["sender"].lower() != s_filter:
            continue
        if st_filter in ("sent", "deferred", "bounced") and ev["status"] != st_filter:
            continue
        if q_filter:
            blob = f"{ev['sender']} {ev['recipient']} {ev['queue_id']} {ev['relay']} {ev['response']} {ev['client_ip']}".lower()
            if q_filter not in blob:
                continue
        filtered.append(ev)
        if len(filtered) >= limit:
            break

    return {
        "summary": {**totals, "by_sender": by_sender},
        "items": filtered,
        "senders": [r["sender"] for r in by_sender],
    }


# ---------------------------------------------------------------------------
# Postfix Rate Limits (read & update safely via postfix-main.cf)
# ---------------------------------------------------------------------------
_RATE_KEYS = [
    "smtpd_client_message_rate_limit",
    "smtpd_client_connection_rate_limit",
    "smtpd_client_recipient_rate_limit",
    "smtpd_client_connection_count_limit",
    "smtpd_recipient_limit",
    "anvil_rate_time_unit",
    "default_destination_concurrency_limit",
    "default_destination_rate_delay",
    "message_size_limit",
    "maximal_queue_lifetime",
    "bounce_queue_lifetime",
    "queue_run_delay",
    "minimal_backoff_time",
    "maximal_backoff_time",
]


def _read_postfix_params() -> dict[str, str]:
    _, out = _exec(["postconf", *_RATE_KEYS])
    result: dict[str, str] = {}
    for line in out.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            result[k.strip()] = v.strip()
    return result


@app.get("/api/rate-limits")
def get_rate_limits(_: str = Depends(require_auth)) -> dict[str, Any]:
    raw = _read_postfix_params()

    def as_int(k: str, default: int = 0) -> int:
        try:
            return int(re.sub(r"[^0-9]", "", raw.get(k, "")) or default)
        except Exception:
            return default

    size_bytes = as_int("message_size_limit", 10240000)
    return {
        "raw": raw,
        "parsed": {
            "smtpd_client_message_rate_limit": as_int("smtpd_client_message_rate_limit", 0),
            "smtpd_client_connection_rate_limit": as_int("smtpd_client_connection_rate_limit", 0),
            "smtpd_client_recipient_rate_limit": as_int("smtpd_client_recipient_rate_limit", 0),
            "smtpd_client_connection_count_limit": as_int("smtpd_client_connection_count_limit", 50),
            "smtpd_recipient_limit": as_int("smtpd_recipient_limit", 1000),
            "default_destination_concurrency_limit": as_int("default_destination_concurrency_limit", 20),
            "default_destination_rate_delay_seconds": as_int("default_destination_rate_delay", 0),
            "message_size_limit_mb": max(1, round(size_bytes / (1024 * 1024))),
            "anvil_rate_time_unit": raw.get("anvil_rate_time_unit", "60s"),
            "maximal_queue_lifetime": raw.get("maximal_queue_lifetime", "5d"),
            "bounce_queue_lifetime": raw.get("bounce_queue_lifetime", "5d"),
            "queue_run_delay": raw.get("queue_run_delay", "300s"),
            "minimal_backoff_time": raw.get("minimal_backoff_time", "300s"),
            "maximal_backoff_time": raw.get("maximal_backoff_time", "4000s"),
        },
    }


@app.put("/api/rate-limits")
def update_rate_limits(body: RateLimitsUpdateReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    size_bytes = body.message_size_limit_mb * 1024 * 1024
    updates = {
        "smtpd_client_message_rate_limit": str(body.smtpd_client_message_rate_limit),
        "smtpd_client_connection_rate_limit": str(body.smtpd_client_connection_rate_limit),
        "smtpd_client_recipient_rate_limit": str(body.smtpd_client_recipient_rate_limit),
        "smtpd_client_connection_count_limit": str(body.smtpd_client_connection_count_limit),
        "smtpd_recipient_limit": str(body.smtpd_recipient_limit),
        "default_destination_concurrency_limit": str(body.default_destination_concurrency_limit),
        "default_destination_rate_delay": f"{body.default_destination_rate_delay_seconds}s",
        "message_size_limit": str(size_bytes),
    }

    # Persist into DMS postfix-main.cf so settings survive container recreations
    cf_path = DMS_CONFIG_DIR / "postfix-main.cf"
    existing_lines: list[str] = []
    if cf_path.exists():
        existing_lines = cf_path.read_text(encoding="utf-8", errors="replace").splitlines()
    kept = [
        ln
        for ln in existing_lines
        if not any(ln.strip().startswith(f"{k} =") or ln.strip().startswith(f"{k}=") for k in updates)
    ]
    for k, v in updates.items():
        kept.append(f"{k} = {v}")
    cf_path.write_text("\n".join(kept).strip() + "\n", encoding="utf-8")

    # Apply immediately via postconf -e and reload postfix
    pairs = [f"{k}={v}" for k, v in updates.items()]
    rc, out = _exec(["postconf", "-e", *pairs])
    if rc != 0:
        raise HTTPException(status_code=500, detail=out.strip() or "postconf update failed")
    rc2, out2 = _exec(["postfix", "reload"])
    if rc2 != 0:
        raise HTTPException(status_code=500, detail=out2.strip() or "postfix reload failed")

    return {"ok": True, "updated": updates}


# ---------------------------------------------------------------------------
# Mailbox Quality & Spam Deliverability Audit
# ---------------------------------------------------------------------------
_CHECK_RBLS = [
    "bl.spamcop.net",
    "b.barracudacentral.org",
    "psbl.surriel.com",
    "dnsbl.sorbs.net",
    "dnsbl-1.uceprotect.net",
    "zen.spamhaus.org",
]


def _check_rbl_ip(ip: str, zone: str) -> tuple[str, str]:
    try:
        addr = ipaddress.ip_address(ip)
        if addr.version != 4:
            return "skip", "IPv6 RBL check not supported"
        rev = ".".join(reversed(ip.split(".")))
        query = f"{rev}.{zone}"
        resolver = dns.resolver.Resolver()
        resolver.lifetime = 3.0
        resolver.timeout = 2.0
        try:
            ans = resolver.resolve(query, "A")
            code_ip = str(ans[0])
            # Spamhaus public-resolver block return codes (127.255.255.*)
            if code_ip.startswith("127.255.255."):
                return "skip", f"Resolver blocked by {zone} ({code_ip}) — use private DNS or Spamhaus DQS key"
            if code_ip == "127.0.0.1":
                return "skip", f"Query blocked by {zone} (127.0.0.1)"
            return "fail", f"Listed on {zone} ({code_ip})"
        except dns.resolver.NXDOMAIN:
            return "pass", "Clean (not listed)"
        except (dns.resolver.NoAnswer, dns.resolver.NoNameservers, dns.exception.Timeout):
            return "skip", f"Timed out or no response from {zone}"
    except Exception as exc:
        return "skip", str(exc)


def _count_spf_lookups(spf: str) -> int:
    return len(re.findall(r"\b(?:include:|a\b|mx\b|ptr\b|exists:|redirect=)", spf, flags=re.IGNORECASE))


def _check_smtp_starttls(host: str) -> tuple[bool, str]:
    try:
        s = socket.create_connection((host, 25), timeout=4)
        banner = s.recv(512).decode(errors="replace").strip()
        s.sendall(b"EHLO healthcheck.local\r\n")
        ehlo = s.recv(1024).decode(errors="replace")
        s.sendall(b"QUIT\r\n")
        s.close()
        has_tls = "STARTTLS" in ehlo.upper()
        return has_tls, f"{banner[:60]} | STARTTLS={'YES' if has_tls else 'NO'}"
    except Exception as exc:
        return False, f"Connection failed: {exc}"


@app.get("/api/deliverability")
def deliverability_audit(_: str = Depends(require_auth)) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []
    score = 100

    def add(
        cid: str,
        category: str,
        domain: str,
        title: str,
        status: str,
        detail: str,
        fix: str,
        penalty: int = 0,
        impact: str = "medium",
    ) -> None:
        nonlocal score
        if status == "fail":
            score -= penalty
        elif status == "warn":
            score -= max(2, penalty // 2)
        checks.append(
            {
                "id": cid,
                "category": category,
                "domain": domain,
                "title": title,
                "status": status,
                "detail": detail,
                "impact": impact,
                "fix": fix,
            }
        )

    # 1. Host A & FCrDNS/PTR
    a_records = _dns_query("A", MAIL_HOSTNAME)
    target_ip = MAIL_PUBLIC_IP or (a_records[0] if a_records else "")
    add(
        "host-a",
        "Host & IP Reputation",
        MAIL_HOSTNAME,
        "Mail Hostname A Record",
        "pass" if target_ip and target_ip in a_records else "fail",
        f"{MAIL_HOSTNAME} → {', '.join(a_records) or 'missing'}",
        f"Create an A record pointing {MAIL_HOSTNAME} to your VPS IP {target_ip or 'YOUR_VPS_IP'}.",
        penalty=15,
        impact="high",
    )

    ptr_records: list[str] = []
    if target_ip:
        try:
            rev = dns.reversename.from_address(target_ip)
            ptr_records = [r.rstrip(".") for r in _dns_query("PTR", str(rev))]
        except Exception:
            try:
                ptr_records = [socket.gethostbyaddr(target_ip)[0]]
            except Exception:
                pass
    ptr_ok = any(MAIL_HOSTNAME.lower() == p.lower() for p in ptr_records)
    add(
        "host-ptr",
        "Host & IP Reputation",
        MAIL_HOSTNAME,
        "Reverse DNS (PTR / FCrDNS)",
        "pass" if ptr_ok else "fail",
        f"{target_ip} → {', '.join(ptr_records) or 'missing'} (expected {MAIL_HOSTNAME})",
        f"Ask your VPS provider (or set in VPS panel) to set reverse DNS (PTR) for {target_ip} to {MAIL_HOSTNAME}. Gmail heavily penalizes missing/mismatched PTR.",
        penalty=20,
        impact="high",
    )

    # 2. TLS certificate
    tls = _read_tls_info()
    days = tls.get("days_remaining")
    if not tls.get("present") or days is None:
        add(
            "host-tls",
            "Security & Transport",
            MAIL_HOSTNAME,
            "TLS Certificate Validity",
            "fail",
            "No valid TLS certificate found",
            f"Run certbot for {MAIL_HOSTNAME} and ensure mailserver mounts /etc/letsencrypt:ro.",
            penalty=15,
            impact="high",
        )
    elif days < 14:
        add(
            "host-tls",
            "Security & Transport",
            MAIL_HOSTNAME,
            "TLS Certificate Validity",
            "warn",
            f"Expires in {days} days ({tls.get('not_after', '')[:10]})",
            f"Renew certificate with: certbot renew --cert-name {MAIL_HOSTNAME} and verify /etc/letsencrypt/renewal/{MAIL_HOSTNAME}.conf exists.",
            penalty=10,
            impact="high",
        )
    else:
        add(
            "host-tls",
            "Security & Transport",
            MAIL_HOSTNAME,
            "TLS Certificate Validity",
            "pass",
            f"Valid for {days} more days (expires {tls.get('not_after', '')[:10]})",
            "",
        )

    # 3. SMTP STARTTLS probe (via docker gateway / public IP fallback localhost)
    tls_ok, tls_detail = _check_smtp_starttls(target_ip or MAIL_HOSTNAME)
    if not tls_ok:
        tls_ok2, tls_detail2 = _check_smtp_starttls(MAIL_HOSTNAME)
        if tls_ok2:
            tls_ok, tls_detail = tls_ok2, tls_detail2
    add(
        "smtp-starttls",
        "Security & Transport",
        MAIL_HOSTNAME,
        "SMTP Port 25 & STARTTLS",
        "pass" if tls_ok else "warn",
        tls_detail,
        "Ensure port 25 is open and Postfix advertises STARTTLS with a valid Let's Encrypt certificate.",
        penalty=10,
        impact="high",
    )

    # 4. Internal server hygiene (Rspamd DKIM + OpenDKIM stopped + Spoof protection + Fail2ban)
    services = {s["name"]: s["state"] for s in _list_services_internal()}
    rspamd_up = services.get("rspamd") == "RUNNING"
    opendkim_up = services.get("opendkim") == "RUNNING"
    add(
        "dkim-engine",
        "Security & Transport",
        MAIL_HOSTNAME,
        "Single DKIM Signer (No Conflict)",
        "pass" if (rspamd_up and not opendkim_up) else "warn",
        f"rspamd={services.get('rspamd', 'UNKNOWN')}, opendkim={services.get('opendkim', 'UNKNOWN')}",
        "Run only one DKIM signer (recommended: ENABLE_RSPAMD=1 and ENABLE_OPENDKIM=0) to avoid duplicate or broken DKIM-Signature headers.",
        penalty=8,
        impact="medium",
    )

    add(
        "fail2ban-active",
        "Security & Transport",
        MAIL_HOSTNAME,
        "Brute-Force Protection (Fail2ban)",
        "pass" if services.get("fail2ban") == "RUNNING" else "warn",
        f"fail2ban={services.get('fail2ban', 'STOPPED')}",
        "Enable ENABLE_FAIL2BAN=1 with cap_add: [NET_ADMIN] so compromised password attempts cannot turn your server into a spam relay.",
        penalty=8,
        impact="medium",
    )

    c = _get_container()
    env_map = dict(e.split("=", 1) for e in c.attrs.get("Config", {}).get("Env", []) if "=" in e)
    spoof_on = env_map.get("SPOOF_PROTECTION") == "1"
    add(
        "spoof-prot",
        "Security & Transport",
        MAIL_HOSTNAME,
        "Sender Spoof Protection",
        "pass" if spoof_on else "warn",
        f"SPOOF_PROTECTION={env_map.get('SPOOF_PROTECTION', '0')}",
        "Set SPOOF_PROTECTION=1 in mailserver.env so authenticated users cannot send mail pretending to be other mailboxes.",
        penalty=6,
        impact="medium",
    )

    # 5. Public RBL blacklist checks
    if target_ip:
        for bl in _CHECK_RBLS:
            st, msg = _check_rbl_ip(target_ip, bl)
            add(
                f"rbl-{bl}",
                "Blacklists (RBL)",
                target_ip,
                f"Blacklist: {bl}",
                st,
                msg,
                f"Request delisting at the {bl} website, stop any compromised/bulk sending, and verify PTR + SPF + DKIM + DMARC before re-checking."
                if st == "fail"
                else "",
                penalty=25,
                impact="high",
            )

    # 6. Per-domain DNS authentication checks
    accounts = _list_accounts_internal()
    domains = sorted({a["domain"] for a in accounts if a["domain"]})
    for d in domains:
        mx = _dns_query("MX", d)
        mx_ok = any(MAIL_HOSTNAME.lower() in m.lower() for m in mx)
        add(
            f"mx-{d}",
            f"Domain Auth · {d}",
            d,
            "MX Record",
            "pass" if mx_ok else "fail",
            ", ".join(mx) or "No MX record found",
            f"Add DNS record: MX @ → 10 {MAIL_HOSTNAME}",
            penalty=10,
            impact="medium",
        )

        txt = _dns_query("TXT", d)
        spfs = [t for t in txt if t.lower().startswith("v=spf1")]
        if not spfs:
            add(
                f"spf-{d}",
                f"Domain Auth · {d}",
                d,
                "SPF Record",
                "fail",
                "Missing SPF record",
                f'Add DNS TXT record on {d}: v=spf1 mx a:{MAIL_HOSTNAME} -all',
                penalty=15,
                impact="high",
            )
        else:
            spf = spfs[0]
            lookups = _count_spf_lookups(spf)
            has_all = "-all" in spf or "~all" in spf
            if len(spfs) > 1:
                add(
                    f"spf-{d}",
                    f"Domain Auth · {d}",
                    d,
                    "SPF Record",
                    "fail",
                    f"Multiple SPF records found ({len(spfs)}) — RFC allows only 1",
                    "Merge all SPF TXT records on this domain into a single v=spf1 ... -all record.",
                    penalty=15,
                    impact="high",
                )
            elif lookups > 10:
                add(
                    f"spf-{d}",
                    f"Domain Auth · {d}",
                    d,
                    "SPF Record",
                    "fail",
                    f"Too many DNS lookups ({lookups}/10): {spf}",
                    "Flatten or remove unused include: mechanisms so SPF stays at or below 10 DNS lookups.",
                    penalty=12,
                    impact="high",
                )
            elif not has_all:
                add(
                    f"spf-{d}",
                    f"Domain Auth · {d}",
                    d,
                    "SPF Record",
                    "warn",
                    f"Weak qualifier (missing -all/~all): {spf}",
                    "End your SPF record with '-all' (strict) or '~all' (softfail) so unauthorized servers are flagged.",
                    penalty=8,
                    impact="medium",
                )
            else:
                add(
                    f"spf-{d}",
                    f"Domain Auth · {d}",
                    d,
                    "SPF Record",
                    "pass",
                    f"{spf} ({lookups}/10 lookups)",
                    "",
                )

        dkim_dns = _dns_query("TXT", f"mail._domainkey.{d}")
        dkim_local = _local_dkim_txt(d, "mail")
        dkim_ok = bool(dkim_dns and dkim_local and _normalize_dkim(dkim_local) in [_normalize_dkim(x) for x in dkim_dns])
        if dkim_ok:
            add(f"dkim-{d}", f"Domain Auth · {d}", d, "DKIM Signature Key", "pass", "Live DNS TXT matches local Rspamd private key (selector: mail)", "")
        elif not dkim_local:
            add(
                f"dkim-{d}",
                f"Domain Auth · {d}",
                d,
                "DKIM Signature Key",
                "fail",
                "No local DKIM key found for this domain",
                f"Go to DNS & DKIM → Generate DKIM for {d} (selector: mail), then publish the generated TXT record.",
                penalty=18,
                impact="high",
            )
        else:
            add(
                f"dkim-{d}",
                f"Domain Auth · {d}",
                d,
                "DKIM Signature Key",
                "fail",
                "DNS record missing or does not match local Rspamd key",
                f"Publish TXT record mail._domainkey.{d} with value: {dkim_local}",
                penalty=18,
                impact="high",
            )

        dmarcs = _dns_query("TXT", f"_dmarc.{d}")
        dmarc = dmarcs[0] if dmarcs else ""
        if not dmarc or "v=dmarc1" not in dmarc.lower():
            add(
                f"dmarc-{d}",
                f"Domain Auth · {d}",
                d,
                "DMARC Policy",
                "fail",
                "Missing _dmarc TXT record",
                f'Add DNS TXT record _dmarc.{d}: v=DMARC1; p=quarantine; rua=mailto:postmaster@{d}',
                penalty=15,
                impact="high",
            )
        elif "p=none" in dmarc.lower():
            add(
                f"dmarc-{d}",
                f"Domain Auth · {d}",
                d,
                "DMARC Policy",
                "warn",
                f"Monitoring only (p=none): {dmarc}",
                f"Once SPF & DKIM pass consistently, upgrade _dmarc.{d} from p=none to p=quarantine or p=reject for stronger spam protection and Gmail/Yahoo compliance.",
                penalty=8,
                impact="medium",
            )
        else:
            add(
                f"dmarc-{d}",
                f"Domain Auth · {d}",
                d,
                "DMARC Policy",
                "pass",
                dmarc,
                "",
            )

    # 7. Real bounce / deferral rate from mail.log
    stats = _parse_mail_stats()
    sent_t = stats["sent_today"]
    bounced_t = stats["bounced_today"]
    deferred_t = stats["deferred_today"]
    attempts = sent_t + bounced_t
    if attempts >= 5:
        bounce_pct = round((bounced_t / attempts) * 100, 1)
        if bounce_pct >= 10:
            add(
                "rep-bounce",
                "Sending Behavior",
                MAIL_HOSTNAME,
                "Bounce Rate (Today)",
                "fail",
                f"{bounce_pct}% bounce rate ({bounced_t} bounced / {attempts} attempts)",
                "Remove invalid recipient addresses from WHMCS/Paymenter/Pterodactyl. High bounce rates (>5%) quickly trigger Gmail spam filtering.",
                penalty=15,
                impact="high",
            )
        elif bounce_pct >= 3:
            add(
                "rep-bounce",
                "Sending Behavior",
                MAIL_HOSTNAME,
                "Bounce Rate (Today)",
                "warn",
                f"{bounce_pct}% bounce rate ({bounced_t} bounced / {attempts} attempts)",
                "Review bounced recipients in the Sent Mail tab and clean up non-existent emails.",
                penalty=8,
                impact="medium",
            )
        else:
            add(
                "rep-bounce",
                "Sending Behavior",
                MAIL_HOSTNAME,
                "Bounce Rate (Today)",
                "pass",
                f"{bounce_pct}% bounce rate ({sent_t} sent, {bounced_t} bounced, {deferred_t} deferred today)",
                "",
            )
    else:
        add(
            "rep-bounce",
            "Sending Behavior",
            MAIL_HOSTNAME,
            "Bounce Rate (Today)",
            "pass",
            f"Low volume today ({sent_t} sent, {bounced_t} bounced, {deferred_t} deferred)",
            "",
        )

    score = max(0, min(100, score))
    if score >= 85 and not any(c["status"] == "fail" for c in checks):
        verdict = "Inbox Ready"
        verdict_level = "ok"
        summary = "Your mail server passes core authentication and reputation checks. Emails are very likely to land in the primary inbox."
    elif score >= 65:
        verdict = "Needs Attention"
        verdict_level = "warn"
        summary = "Core delivery works, but a few warnings or failures could send some emails to spam. Fix the highlighted items below."
    else:
        verdict = "High Spam Risk"
        verdict_level = "err"
        summary = "One or more critical deliverability checks failed. Follow the fix steps below before sending important mail."

    counts = {
        "pass": sum(1 for c in checks if c["status"] == "pass"),
        "warn": sum(1 for c in checks if c["status"] == "warn"),
        "fail": sum(1 for c in checks if c["status"] == "fail"),
        "skip": sum(1 for c in checks if c["status"] == "skip"),
    }

    return {
        "score": score,
        "verdict": verdict,
        "verdict_level": verdict_level,
        "summary": summary,
        "counts": counts,
        "checked_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "hostname": MAIL_HOSTNAME,
        "public_ip": target_ip,
        "checks": checks,
    }


# ---------------------------------------------------------------------------
# Logs
# ---------------------------------------------------------------------------
@app.get("/api/logs")
def get_logs(
    source: str = Query("mail"),
    lines: int = Query(200, ge=20, le=1000),
    q: str = Query("", max_length=120),
    _: str = Depends(require_auth),
) -> dict[str, Any]:
    filename = LOG_FILES.get(source)
    if not filename:
        raise HTTPException(status_code=400, detail="Invalid log source")
    raw = _tail_lines(DMS_LOGS_DIR / filename, lines * 3 if q else lines)
    if q:
        needle = q.lower()
        raw = [ln for ln in raw if needle in ln.lower()][-lines:]
    return {"source": source, "lines": raw}


# ---------------------------------------------------------------------------
# Inbox / Sent Archive Reader & Reply APIs
# ---------------------------------------------------------------------------
class MarkReadReq(BaseModel):
    mailbox: str
    filename: str
    is_read: bool = True


class ReplyReq(BaseModel):
    from_addr: str
    to_addr: str
    subject: str = Field(min_length=1, max_length=250)
    body: str = Field(min_length=1, max_length=50000)
    in_reply_to: str = ""
    references: str = ""
    source_mailbox: str = ""
    source_filename: str = ""


class SupportMailboxReq(BaseModel):
    email: str
    enabled: bool
    notify_enabled: bool = True
    label: str = ""


class NotificationChannelCreateReq(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    type: str
    config: dict[str, Any]
    enabled: bool = True


class NotificationChannelToggleReq(BaseModel):
    enabled: bool


def _extract_bare_email(val: str) -> str:
    m = re.search(r"([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})", val or "")
    return m.group(1).lower() if m else val.strip().lower()


@app.get("/api/mail/mailboxes")
def mail_mailboxes(_: str = Depends(require_auth)) -> dict[str, Any]:
    all_accs = [a["email"] for a in _list_accounts_internal()]
    support_state = mail_service.get_support_state(all_accs)
    mb_info = {m["email"]: m for m in support_state["mailboxes"]}
    mailboxes = []
    for acc in all_accs:
        if acc == mail_service.ARCHIVE_MAILBOX:
            continue
        info = mb_info.get(acc, {})
        mailboxes.append(
            {
                "email": acc,
                "is_support": bool(info.get("is_support")),
                "notify_enabled": bool(info.get("notify_enabled")),
                "label": info.get("label", ""),
                "unread_count": int(info.get("unread_count", 0)),
            }
        )
    return {"mailboxes": mailboxes, "archive_mailbox": mail_service.ARCHIVE_MAILBOX}


@app.get("/api/mail/messages")
def mail_messages(
    mailbox: str = Query("__all_sent__"),
    folder: str = Query("inbox"),
    q: str = Query("", max_length=120),
    unread_only: bool = Query(False),
    limit: int = Query(100, ge=10, le=300),
    _: str = Depends(require_auth),
) -> dict[str, Any]:
    if mailbox != "__all_sent__" and not EMAIL_RE.match(mailbox.strip().lower()):
        raise HTTPException(status_code=400, detail="Invalid mailbox")
    if folder not in mail_service.FOLDER_MAP:
        raise HTTPException(status_code=400, detail="Invalid folder")
    all_accs = [a["email"] for a in _list_accounts_internal()]
    items = mail_service.list_messages(
        mailbox=mailbox.strip().lower() if mailbox != "__all_sent__" else "__all_sent__",
        folder=folder,
        query=q,
        unread_only=unread_only,
        limit=limit,
        all_accounts=all_accs,
    )
    return {"items": items}


@app.get("/api/mail/message")
def mail_message_detail(
    mailbox: str = Query(...),
    folder: str = Query("inbox"),
    filename: str = Query(...),
    _: str = Depends(require_auth),
) -> dict[str, Any]:
    if not EMAIL_RE.match(mailbox.strip().lower()):
        raise HTTPException(status_code=400, detail="Invalid mailbox")
    if folder not in mail_service.FOLDER_MAP:
        raise HTTPException(status_code=400, detail="Invalid folder")
    detail = mail_service.get_message_detail(mailbox.strip().lower(), folder, filename)
    if not detail:
        raise HTTPException(status_code=404, detail="Message not found")
    mail_service.mark_message_read(mailbox.strip().lower(), filename, True)
    return detail


@app.get("/api/mail/attachment")
def mail_attachment(
    mailbox: str = Query(...),
    folder: str = Query("inbox"),
    filename: str = Query(...),
    index: int = Query(..., ge=0, le=50),
    _: str = Depends(require_auth),
):
    if not EMAIL_RE.match(mailbox.strip().lower()):
        raise HTTPException(status_code=400, detail="Invalid mailbox")
    att = mail_service.get_attachment_bytes(mailbox.strip().lower(), folder, filename, index)
    if not att:
        raise HTTPException(status_code=404, detail="Attachment not found")
    fname, ctype, data = att
    safe_name = re.sub(r'[^a-zA-Z0-9._-]', "_", fname)
    return RawResponse(
        content=data,
        media_type=ctype,
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )


@app.post("/api/mail/mark-read")
def mail_mark_read(body: MarkReadReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    if not EMAIL_RE.match(body.mailbox.strip().lower()):
        raise HTTPException(status_code=400, detail="Invalid mailbox")
    mail_service.mark_message_read(body.mailbox.strip().lower(), body.filename, body.is_read)
    return {"ok": True}


@app.post("/api/mail/reply")
def mail_reply(body: ReplyReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    from_addr = _extract_bare_email(body.from_addr)
    to_addr = _extract_bare_email(body.to_addr)
    if not EMAIL_RE.match(from_addr):
        raise HTTPException(status_code=400, detail="Invalid sender mailbox")
    if not EMAIL_RE.match(to_addr):
        raise HTTPException(status_code=400, detail="Invalid recipient email")
    ok, err = mail_service.send_smtp_message(
        from_addr=from_addr,
        to_addr=to_addr,
        subject=body.subject.strip(),
        text_body=body.body,
        in_reply_to=body.in_reply_to.strip(),
        references=body.references.strip(),
    )
    if not ok:
        raise HTTPException(status_code=500, detail=f"Failed to send reply: {err}")
    if body.source_mailbox and body.source_filename:
        mail_service.mark_message_read(body.source_mailbox.strip().lower(), body.source_filename, True, replied=True)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Support Mailboxes & Guaranteed Notification Channels APIs
# ---------------------------------------------------------------------------
@app.get("/api/support")
def support_state(_: str = Depends(require_auth)) -> dict[str, Any]:
    all_accs = [a["email"] for a in _list_accounts_internal()]
    return mail_service.get_support_state(all_accs)


@app.put("/api/support/mailbox")
def support_set_mailbox(body: SupportMailboxReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    addr = body.email.strip().lower()
    if not EMAIL_RE.match(addr):
        raise HTTPException(status_code=400, detail="Invalid email address")
    mail_service.upsert_support_mailbox(addr, body.enabled, body.notify_enabled, body.label)
    return {"ok": True}


@app.post("/api/support/channels")
def support_add_channel(body: NotificationChannelCreateReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    ctype = body.type.strip().lower()
    if ctype not in ("discord", "telegram", "webhook", "email"):
        raise HTTPException(status_code=400, detail="Type must be discord, telegram, webhook, or email")
    cid = mail_service.create_channel(body.name, ctype, body.config, body.enabled)
    return {"ok": True, "id": cid}


@app.put("/api/support/channels/{channel_id}")
def support_toggle_channel(channel_id: int, body: NotificationChannelToggleReq, _: str = Depends(require_auth)) -> dict[str, Any]:
    if not mail_service.toggle_channel(channel_id, body.enabled):
        raise HTTPException(status_code=404, detail="Channel not found")
    return {"ok": True}


@app.delete("/api/support/channels/{channel_id}")
def support_delete_channel(channel_id: int, _: str = Depends(require_auth)) -> dict[str, Any]:
    if not mail_service.delete_channel(channel_id):
        raise HTTPException(status_code=404, detail="Channel not found")
    return {"ok": True}


@app.post("/api/support/channels/{channel_id}/test")
def support_test_channel(channel_id: int, _: str = Depends(require_auth)) -> dict[str, Any]:
    ch = mail_service.get_channel_full(channel_id)
    if not ch:
        raise HTTPException(status_code=404, detail="Channel not found")
    ok, err = mail_service.dispatch_channel(
        ch,
        {
            "mailbox": "support@azioncloud.com",
            "from_addr": "test@azioncloud.com",
            "subject": "Test Notification — AzionCloud Mail Support",
            "snippet": "This is a live test alert confirming your support mailbox notification channel works properly.",
        },
    )
    if not ok:
        raise HTTPException(status_code=400, detail=f"Test notification failed: {err}")
    return {"ok": True}


@app.post("/api/support/deliveries/{delivery_id}/retry")
def support_retry_delivery(delivery_id: int, _: str = Depends(require_auth)) -> dict[str, Any]:
    if not mail_service.retry_delivery_now(delivery_id):
        raise HTTPException(status_code=404, detail="Delivery record not found")
    return {"ok": True}


@app.get("/api/support/alerts")
def support_alerts(_: str = Depends(require_auth)) -> dict[str, Any]:
    return mail_service.get_alerts_summary()


# ---------------------------------------------------------------------------
# Static SPA frontend serving
# ---------------------------------------------------------------------------
if (STATIC_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(STATIC_DIR / "assets")), name="assets")


@app.get("/{full_path:path}")
def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found")
    candidate = (STATIC_DIR / full_path).resolve()
    if full_path and candidate.is_file() and str(candidate).startswith(str(STATIC_DIR.resolve())):
        return FileResponse(str(candidate))
    index_file = STATIC_DIR / "index.html"
    if index_file.exists():
        return FileResponse(str(index_file))
    return JSONResponse({"status": "frontend not built"}, status_code=200)
