import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Clock, Gauge, Info, RefreshCw, Save } from 'lucide-react'
import { api, type RateLimitsData, type RateLimitsParsed } from '../api'

const PRESETS: Array<{ label: string; desc: string; values: Partial<RateLimitsParsed> }> = [
  {
    label: 'Unlimited (Default)',
    desc: 'No per-minute client cap, 20 parallel/domain',
    values: {
      smtpd_client_message_rate_limit: 0,
      smtpd_client_connection_rate_limit: 0,
      smtpd_client_recipient_rate_limit: 0,
      smtpd_client_connection_count_limit: 50,
      smtpd_recipient_limit: 1000,
      default_destination_concurrency_limit: 20,
      default_destination_rate_delay_seconds: 0,
      message_size_limit_mb: 10,
    },
  },
  {
    label: 'Gmail-Friendly Warmup',
    desc: '30/min per client, 5 parallel/domain, 1s spacing',
    values: {
      smtpd_client_message_rate_limit: 30,
      smtpd_client_connection_rate_limit: 30,
      smtpd_client_recipient_rate_limit: 60,
      smtpd_client_connection_count_limit: 20,
      smtpd_recipient_limit: 100,
      default_destination_concurrency_limit: 5,
      default_destination_rate_delay_seconds: 1,
      message_size_limit_mb: 25,
    },
  },
  {
    label: 'Strict Anti-Abuse',
    desc: '10/min per client, 3 parallel/domain, 2s spacing',
    values: {
      smtpd_client_message_rate_limit: 10,
      smtpd_client_connection_rate_limit: 15,
      smtpd_client_recipient_rate_limit: 20,
      smtpd_client_connection_count_limit: 10,
      smtpd_recipient_limit: 50,
      default_destination_concurrency_limit: 3,
      default_destination_rate_delay_seconds: 2,
      message_size_limit_mb: 15,
    },
  },
]

export function RateLimitsTab({
  notify,
}: {
  notify: (msg: string, kind?: 'ok' | 'err') => void
}) {
  const [data, setData] = useState<RateLimitsData | null>(null)
  const [form, setForm] = useState<RateLimitsParsed | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api<RateLimitsData>('/api/rate-limits')
      setData(res)
      setForm(res.parsed)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load rate limits', 'err')
    } finally {
      setLoading(false)
    }
  }, [notify])

  useEffect(() => {
    load()
  }, [load])

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!form) return
    setSaving(true)
    try {
      await api('/api/rate-limits', {
        method: 'PUT',
        body: JSON.stringify({
          smtpd_client_message_rate_limit: Number(form.smtpd_client_message_rate_limit),
          smtpd_client_connection_rate_limit: Number(form.smtpd_client_connection_rate_limit),
          smtpd_client_recipient_rate_limit: Number(form.smtpd_client_recipient_rate_limit),
          smtpd_client_connection_count_limit: Number(form.smtpd_client_connection_count_limit),
          smtpd_recipient_limit: Number(form.smtpd_recipient_limit),
          default_destination_concurrency_limit: Number(form.default_destination_concurrency_limit),
          default_destination_rate_delay_seconds: Number(form.default_destination_rate_delay_seconds),
          message_size_limit_mb: Number(form.message_size_limit_mb),
        }),
      })
      notify('Rate limits saved to postfix-main.cf and Postfix reloaded')
      await load()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save rate limits', 'err')
    } finally {
      setSaving(false)
    }
  }

  if (!data || !form) {
    return <div className="card p-8 text-center text-xs text-slate-400">Loading Postfix rate limits...</div>
  }

  const p = data.parsed

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="card p-4">
          <div className="text-xs text-slate-400">Messages / {p.anvil_rate_time_unit} (per IP)</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-white">
            {p.smtpd_client_message_rate_limit === 0 ? 'Unlimited' : p.smtpd_client_message_rate_limit}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">0 = no Postfix cap</p>
        </div>

        <div className="card p-4">
          <div className="text-xs text-slate-400">Parallel Deliveries / Domain</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-white">
            {p.default_destination_concurrency_limit}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Spacing: {p.default_destination_rate_delay_seconds}s between sends
          </p>
        </div>

        <div className="card p-4">
          <div className="text-xs text-slate-400">Max Recipients / Email</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-white">{p.smtpd_recipient_limit}</div>
          <p className="mt-1 text-[11px] text-slate-500">Max {p.smtpd_client_connection_count_limit} simultaneous conns</p>
        </div>

        <div className="card p-4">
          <div className="text-xs text-slate-400">Max Message Size</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-white">{p.message_size_limit_mb} MB</div>
          <p className="mt-1 text-[11px] text-slate-500">Includes attachments &amp; encoding</p>
        </div>
      </div>

      <div className="rounded-2xl border border-indigo-500/25 bg-indigo-500/10 p-4 text-xs text-indigo-100">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-indigo-300" />
          <div className="space-y-1">
            <p className="font-medium text-white">Why mails sometimes sit in the queue even with unlimited rate limits:</p>
            <p className="text-indigo-200/90">
              Even when Postfix has no sending limit, receiving providers (like Gmail/Outlook) enforce their own limits — for example, temporary errors like <code className="font-mono">452-4.2.2 over quota</code> (recipient inbox full) or greylisting. Postfix keeps them queued and retries every <strong>{p.queue_run_delay}</strong> (backing off between {p.minimal_backoff_time} and {p.maximal_backoff_time}) for up to <strong>{p.maximal_queue_lifetime}</strong>.
            </p>
          </div>
        </div>
      </div>

      <form onSubmit={save} className="card space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <Gauge className="h-4 w-4 text-indigo-400" /> Edit Postfix Rate &amp; Concurrency Limits
          </div>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => setForm({ ...form, ...preset.values })}
                className="btn-secondary py-1.5 text-xs"
                title={preset.desc}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs text-slate-300">Messages / {p.anvil_rate_time_unit} per IP</label>
            <input
              type="number"
              min={0}
              max={100000}
              className="input font-mono text-xs"
              value={form.smtpd_client_message_rate_limit}
              onChange={(e) => setForm({ ...form, smtpd_client_message_rate_limit: Number(e.target.value) })}
            />
            <p className="mt-1 text-[10px] text-slate-500">0 = unlimited</p>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Connections / {p.anvil_rate_time_unit} per IP</label>
            <input
              type="number"
              min={0}
              max={100000}
              className="input font-mono text-xs"
              value={form.smtpd_client_connection_rate_limit}
              onChange={(e) => setForm({ ...form, smtpd_client_connection_rate_limit: Number(e.target.value) })}
            />
            <p className="mt-1 text-[10px] text-slate-500">0 = unlimited</p>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Recipients / {p.anvil_rate_time_unit} per IP</label>
            <input
              type="number"
              min={0}
              max={100000}
              className="input font-mono text-xs"
              value={form.smtpd_client_recipient_rate_limit}
              onChange={(e) => setForm({ ...form, smtpd_client_recipient_rate_limit: Number(e.target.value) })}
            />
            <p className="mt-1 text-[10px] text-slate-500">0 = unlimited</p>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Max Simultaneous Conns / IP</label>
            <input
              type="number"
              min={1}
              max={1000}
              className="input font-mono text-xs"
              value={form.smtpd_client_connection_count_limit}
              onChange={(e) => setForm({ ...form, smtpd_client_connection_count_limit: Number(e.target.value) })}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Max Recipients per Email</label>
            <input
              type="number"
              min={1}
              max={10000}
              className="input font-mono text-xs"
              value={form.smtpd_recipient_limit}
              onChange={(e) => setForm({ ...form, smtpd_recipient_limit: Number(e.target.value) })}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Parallel Sends / Dest Domain</label>
            <input
              type="number"
              min={1}
              max={200}
              className="input font-mono text-xs"
              value={form.default_destination_concurrency_limit}
              onChange={(e) => setForm({ ...form, default_destination_concurrency_limit: Number(e.target.value) })}
            />
            <p className="mt-1 text-[10px] text-slate-500">Keep ≤10 for Gmail warmup</p>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Delay Between Sends (seconds)</label>
            <input
              type="number"
              min={0}
              max={300}
              className="input font-mono text-xs"
              value={form.default_destination_rate_delay_seconds}
              onChange={(e) => setForm({ ...form, default_destination_rate_delay_seconds: Number(e.target.value) })}
            />
            <p className="mt-1 text-[10px] text-slate-500">0 = send immediately</p>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Max Message Size (MB)</label>
            <input
              type="number"
              min={1}
              max={100}
              className="input font-mono text-xs"
              value={form.message_size_limit_mb}
              onChange={(e) => setForm({ ...form, message_size_limit_mb: Number(e.target.value) })}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Clock className="h-3.5 w-3.5" />
            Persists to <code className="font-mono text-slate-300">postfix-main.cf</code> and reloads Postfix live.
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={load} disabled={loading} className="btn-secondary text-xs">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Reset
            </button>
            <button type="submit" disabled={saving} className="btn-primary text-xs">
              <Save className="h-3.5 w-3.5" /> {saving ? 'Saving...' : 'Save & Reload Postfix'}
            </button>
          </div>
        </div>
      </form>

      <div className="card p-5">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium text-white">
          <Clock className="h-4 w-4 text-cyan-400" /> Queue Retry Schedule
        </div>
        <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-3">
            <div className="text-slate-400">Queue Scan Interval</div>
            <div className="mt-1 font-mono text-sm font-semibold text-white">{p.queue_run_delay}</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-3">
            <div className="text-slate-400">Min Retry Backoff</div>
            <div className="mt-1 font-mono text-sm font-semibold text-white">{p.minimal_backoff_time}</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-3">
            <div className="text-slate-400">Max Retry Backoff</div>
            <div className="mt-1 font-mono text-sm font-semibold text-white">{p.maximal_backoff_time}</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-3">
            <div className="text-slate-400">Max Queue Lifetime</div>
            <div className="mt-1 font-mono text-sm font-semibold text-white">{p.maximal_queue_lifetime}</div>
          </div>
        </div>
      </div>
    </div>
  )
}
