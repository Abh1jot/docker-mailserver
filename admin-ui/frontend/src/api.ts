export interface ServiceItem {
  name: string
  state: string
  detail: string
}

export interface OffenderItem {
  ip: string
  attempts: number
  usernames: string[]
}

export interface OverviewData {
  hostname: string
  container: {
    name: string
    status: string
    health: string
    started_at: string
    dms_version: string
  }
  services: ServiceItem[]
  counts: {
    accounts: number
    domains: number
    queue: number
    banned_ips: number
  }
  stats: {
    sent_today: number
    bounced_today: number
    deferred_today: number
    inbound_today: number
    auth_failed_today: number
    top_offenders: OffenderItem[]
  }
  tls: {
    present: boolean
    subject?: string
    issuer?: string
    not_before?: string
    not_after?: string
    days_remaining?: number
    error?: string
  }
  storage: {
    mail_data: string
    logs: string
    config: string
  }
}

export interface AccountItem {
  email: string
  domain: string
  used: string
  quota: string
  percent: string
}

export interface AliasItem {
  alias: string
  recipient: string
}

export interface DomainDnsItem {
  domain: string
  mx: string[]
  mx_ok: boolean
  spf: string
  spf_ok: boolean
  dmarc: string
  dmarc_ok: boolean
  dkim_dns: string
  dkim_local: string
  dkim_ok: boolean
  selector: string
}

export interface DnsData {
  mail_hostname: string
  a_records: string[]
  public_ip: string
  ptr_records: string[]
  ptr_ok: boolean
  domains: DomainDnsItem[]
}

export interface JailItem {
  name: string
  currently_failed: number
  total_failed: number
  currently_banned: number
  total_banned: number
  banned_ips: string[]
  ignore_ips: string[]
}

export interface Fail2banData {
  running: boolean
  jails: JailItem[]
  auth_failed_today: number
  top_offenders: OffenderItem[]
}

export interface QueueItem {
  queue_id: string
  queue_name: string
  arrival_time: number
  message_size: number
  sender: string
  recipients: Array<{ address: string; delay_reason?: string }>
}

export interface SentMailEvent {
  timestamp: string
  queue_id: string
  sender: string
  from_header: string
  sasl_user: string
  client_ip: string
  recipient: string
  relay: string
  delay: string
  dsn: string
  status: 'sent' | 'deferred' | 'bounced'
  response: string
  size: number
}

export interface SentSenderSummary {
  sender: string
  total: number
  sent: number
  deferred: number
  bounced: number
}

export interface SentLogsData {
  summary: {
    total: number
    sent: number
    deferred: number
    bounced: number
    by_sender: SentSenderSummary[]
  }
  items: SentMailEvent[]
  senders: string[]
}

export interface RateLimitsParsed {
  smtpd_client_message_rate_limit: number
  smtpd_client_connection_rate_limit: number
  smtpd_client_recipient_rate_limit: number
  smtpd_client_connection_count_limit: number
  smtpd_recipient_limit: number
  default_destination_concurrency_limit: number
  default_destination_rate_delay_seconds: number
  message_size_limit_mb: number
  anvil_rate_time_unit: string
  maximal_queue_lifetime: string
  bounce_queue_lifetime: string
  queue_run_delay: string
  minimal_backoff_time: string
  maximal_backoff_time: string
}

export interface RateLimitsData {
  raw: Record<string, string>
  parsed: RateLimitsParsed
}

export interface DeliverabilityCheck {
  id: string
  category: string
  domain: string
  title: string
  status: 'pass' | 'warn' | 'fail' | 'skip'
  detail: string
  impact: string
  fix: string
}

export interface DeliverabilityData {
  score: number
  verdict: string
  verdict_level: 'ok' | 'warn' | 'err'
  summary: string
  counts: { pass: number; warn: number; fail: number; skip: number }
  checked_at: string
  hostname: string
  public_ip: string
  checks: DeliverabilityCheck[]
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  })
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    window.dispatchEvent(new Event('dms-unauthorized'))
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.detail || `Request failed (${res.status})`)
  }
  return data as T
}

export function generateStrongPassword(len = 20): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_'
  const arr = new Uint32Array(len)
  crypto.getRandomValues(arr)
  return Array.from(arr, (n) => chars[n % chars.length]).join('')
}
