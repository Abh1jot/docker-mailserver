import { useCallback, useEffect, useState } from 'react'
import { Mail, RefreshCw, Search } from 'lucide-react'
import { api, type SentLogsData } from '../api'

function statusBadge(st: string) {
  if (st === 'sent') return 'badge-ok'
  if (st === 'deferred') return 'badge-warn'
  return 'badge-err'
}

export function SentLogsTab({
  notify,
}: {
  notify: (msg: string, kind?: 'ok' | 'err') => void
}) {
  const [data, setData] = useState<SentLogsData | null>(null)
  const [sender, setSender] = useState('')
  const [status, setStatus] = useState<'all' | 'sent' | 'deferred' | 'bounced'>('all')
  const [query, setQuery] = useState('')
  const [archived, setArchived] = useState(false)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        sender,
        status,
        q: query,
        limit: '300',
        include_archived: String(archived),
      })
      const res = await api<SentLogsData>(`/api/sent-logs?${qs.toString()}`)
      setData(res)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load sent mail logs', 'err')
    } finally {
      setLoading(false)
    }
  }, [sender, status, query, archived, notify])

  useEffect(() => {
    load()
  }, [load])

  return (
    <div className="space-y-5">
      {data && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <button
            onClick={() => setSender('')}
            className={`card p-4 text-left transition ${sender === '' ? 'border-indigo-500/60 bg-indigo-950/20' : 'hover:border-slate-700'}`}
          >
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>All Mailboxes</span>
              <Mail className="h-3.5 w-3.5 text-indigo-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold text-white">{data.summary.total}</div>
            <div className="mt-1 flex gap-2 text-[11px]">
              <span className="text-emerald-300">{data.summary.sent} sent</span>
              <span className="text-amber-300">{data.summary.deferred} def</span>
              <span className="text-rose-300">{data.summary.bounced} bnc</span>
            </div>
          </button>

          {data.summary.by_sender.slice(0, 7).map((row) => (
            <button
              key={row.sender}
              onClick={() => setSender(sender === row.sender ? '' : row.sender)}
              className={`card p-4 text-left transition ${sender === row.sender ? 'border-indigo-500/60 bg-indigo-950/20' : 'hover:border-slate-700'}`}
            >
              <div className="truncate font-mono text-xs text-slate-300" title={row.sender}>
                {row.sender}
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold text-white">{row.total}</div>
              <div className="mt-1 flex gap-2 text-[11px]">
                <span className="text-emerald-300">{row.sent} sent</span>
                {row.deferred > 0 && <span className="text-amber-300">{row.deferred} def</span>}
                {row.bounced > 0 && <span className="text-rose-300">{row.bounced} bnc</span>}
              </div>
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <select
          className="input max-w-[230px] py-2 font-mono text-xs"
          value={sender}
          onChange={(e) => setSender(e.target.value)}
        >
          <option value="">All sender mailboxes</option>
          {(data?.senders || []).map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>

        <div className="inline-flex rounded-xl border border-slate-800 bg-[#0b1120] p-1">
          {(['all', 'sent', 'deferred', 'bounced'] as const).map((st) => (
            <button
              key={st}
              onClick={() => setStatus(st)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition ${
                status === st ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="relative min-w-[200px] max-w-sm flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            className="input py-2 pl-9 text-xs"
            placeholder="Search recipient, relay, response, queue ID..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={archived}
            onChange={(e) => setArchived(e.target.checked)}
            className="rounded accent-indigo-500"
          />
          Include older (.gz) logs
        </label>

        <button onClick={load} disabled={loading} className="btn-secondary py-2 text-xs">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-[#0b1120] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-3">Time</th>
                <th className="px-4 py-3">From (Mailbox)</th>
                <th className="px-4 py-3">To (Recipient)</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Delay</th>
                <th className="px-4 py-3">Size</th>
                <th className="px-4 py-3">Queue ID</th>
                <th className="px-4 py-3">SMTP Response</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {(data?.items || []).map((ev, i) => (
                <tr key={`${ev.queue_id}-${ev.timestamp}-${i}`} className="align-top hover:bg-slate-800/30">
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-400">
                    {ev.timestamp ? new Date(ev.timestamp).toLocaleString() : '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-white">
                    <div>{ev.sender}</div>
                    {ev.client_ip && <div className="text-[10px] text-slate-500">via {ev.client_ip}</div>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-indigo-300">{ev.recipient}</td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className={statusBadge(ev.status)}>{ev.status}</span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-400">{ev.delay}s</td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-400">
                    {ev.size ? `${(ev.size / 1024).toFixed(1)}K` : '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-400">{ev.queue_id}</td>
                  <td className="min-w-[260px] max-w-md px-4 py-3 font-mono text-[11px] text-slate-300">
                    <div className="break-words">{ev.response}</div>
                    <div className="mt-0.5 text-[10px] text-slate-500">relay: {ev.relay} · dsn={ev.dsn}</div>
                  </td>
                </tr>
              ))}
              {data && data.items.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                    No outbound mail logs match the current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
