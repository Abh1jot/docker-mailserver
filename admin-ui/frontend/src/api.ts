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
