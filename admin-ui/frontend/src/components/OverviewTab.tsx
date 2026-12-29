import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  HardDrive,
  ListTodo,
  Lock,
  Mail,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react'
import type { OverviewData } from '../api'

function formatUptime(startedAt: string): string {
  if (!startedAt) return '—'
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000))
  const d = Math.floor(diffSec / 86400)
  const h = Math.floor((diffSec % 86400) / 3600)
  const m = Math.floor((diffSec % 3600) / 60)
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

const KEY_SERVICES = new Set([
  'mailserver',
  'postfix',
  'dovecot',
  'rspamd',
  'rspamd-redis',
  'fail2ban',
  'changedetector',
  'cron',
  'rsyslog',
  'opendkim',
])

export function OverviewTab({
  data,
  onNavigate,
}: {
  data: OverviewData
  onNavigate: (tab: string) => void
}) {
  const daysLeft = data.tls.days_remaining
  const tlsBadge =
    !data.tls.present || daysLeft === undefined
      ? 'badge-err'
      : daysLeft < 15
        ? 'badge-err'
        : daysLeft < 30
          ? 'badge-warn'
          : 'badge-ok'

  const shownServices = data.services.filter((s) => KEY_SERVICES.has(s.name))

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="card p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">Container Health</span>
            <Activity className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold capitalize text-white">{data.container.health}</span>
            <span className="badge-ok">{data.container.dms_version}</span>
          </div>
          <p className="mt-1.5 text-xs text-slate-400">
            Uptime {formatUptime(data.container.started_at)} · {data.hostname}
          </p>
        </div>

        <button onClick={() => onNavigate('accounts')} className="card p-5 text-left transition hover:border-slate-700">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">Mailboxes</span>
            <Users className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold text-white">{data.counts.accounts}</span>
            <span className="badge-muted">{data.counts.domains} domains</span>
          </div>
          <p className="mt-1.5 text-xs text-slate-400">Storage used: {data.storage.mail_data}</p>
        </button>

        <button onClick={() => onNavigate('queue')} className="card p-5 text-left transition hover:border-slate-700">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">Mail Queue</span>
            <ListTodo className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold text-white">{data.counts.queue}</span>
            <span className={data.counts.queue > 10 ? 'badge-warn' : 'badge-ok'}>
              {data.counts.queue === 0 ? 'Clear' : 'Pending'}
            </span>
          </div>
          <p className="mt-1.5 text-xs text-slate-400">
            Deferred today: {data.stats.deferred_today} · Bounced: {data.stats.bounced_today}
          </p>
        </button>

        <button onClick={() => onNavigate('security')} className="card p-5 text-left transition hover:border-slate-700">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">Security</span>
            <ShieldAlert className="h-4 w-4 text-rose-400" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-2xl font-semibold text-white">{data.counts.banned_ips}</span>
            <span className={data.stats.auth_failed_today > 0 ? 'badge-warn' : 'badge-ok'}>
              {data.stats.auth_failed_today} failed today
            </span>
          </div>
          <p className="mt-1.5 text-xs text-slate-400">Active Fail2ban banned IPs</p>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="card p-5">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <Mail className="h-4 w-4 text-indigo-400" />
            Today&apos;s Traffic
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-400">
                <ArrowUpRight className="h-3.5 w-3.5 text-emerald-400" /> Sent
              </div>
              <div className="mt-1 font-mono text-2xl font-semibold text-white">{data.stats.sent_today}</div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-400">
                <ArrowDownLeft className="h-3.5 w-3.5 text-cyan-400" /> Inbound
              </div>
              <div className="mt-1 font-mono text-2xl font-semibold text-white">{data.stats.inbound_today}</div>
            </div>
          </div>
        </div>

        <div className="card p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-medium text-white">
              <Lock className="h-4 w-4 text-emerald-400" />
              TLS Certificate
            </div>
            <span className={tlsBadge}>{daysLeft !== undefined ? `${daysLeft}d left` : 'Missing'}</span>
          </div>
          <p className="mt-3 font-mono text-xs text-slate-300">{data.tls.subject || 'No certificate found'}</p>
          <p className="mt-1 text-xs text-slate-400">
            Expires:{' '}
            {data.tls.not_after
              ? new Date(data.tls.not_after).toLocaleDateString(undefined, {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : '—'}
          </p>
        </div>

        <div className="card p-5">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <HardDrive className="h-4 w-4 text-amber-400" />
            Volume Usage
          </div>
          <div className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-400">Mailboxes (`mail-data`)</span>
              <span className="font-mono text-slate-200">{data.storage.mail_data}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Logs (`mail-logs`)</span>
              <span className="font-mono text-slate-200">{data.storage.logs}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Config (`dms/config`)</span>
              <span className="font-mono text-slate-200">{data.storage.config}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="text-xs text-slate-400">
          Quick actions for deliverability, outbound tracking, and rate control:
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => onNavigate('deliverability')} className="btn-primary py-1.5 text-xs">
            <ShieldCheck className="h-3.5 w-3.5" /> Check Mailbox Spam Score
          </button>
          <button onClick={() => onNavigate('sent')} className="btn-secondary py-1.5 text-xs">
            <ArrowUpRight className="h-3.5 w-3.5" /> View All Sent Mails
          </button>
          <button onClick={() => onNavigate('limits')} className="btn-secondary py-1.5 text-xs">
            <Activity className="h-3.5 w-3.5" /> Rate Limits
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <div className="mb-4 flex items-center gap-2 text-sm font-medium text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            Core Daemons
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {shownServices.map((s) => (
              <div
                key={s.name}
                className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-[#0b1120] px-3.5 py-2.5"
              >
                <span className="font-mono text-xs text-slate-200">{s.name}</span>
                <span className={s.state === 'RUNNING' ? 'badge-ok' : 'badge-muted'}>{s.state}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-medium text-white">
              <ShieldAlert className="h-4 w-4 text-rose-400" />
              Top Failed Login IPs Today
            </div>
            <button onClick={() => onNavigate('security')} className="text-xs text-indigo-400 hover:text-indigo-300">
              Manage →
            </button>
          </div>
          {data.stats.top_offenders.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">No failed SASL login attempts today.</p>
          ) : (
            <div className="space-y-2">
              {data.stats.top_offenders.slice(0, 6).map((o) => (
                <div
                  key={o.ip}
                  className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-[#0b1120] px-3.5 py-2"
                >
                  <div>
                    <div className="font-mono text-xs text-slate-200">{o.ip}</div>
                    <div className="text-[11px] text-slate-500">{o.usernames.join(', ') || 'unknown'}</div>
                  </div>
                  <span className="badge-err font-mono">{o.attempts}×</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
