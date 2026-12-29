import { Info, RefreshCw, RotateCw, Send, Trash2 } from 'lucide-react'
import { api, type QueueItem } from '../api'

export function QueueTab({
  items,
  onReload,
  notify,
}: {
  items: QueueItem[]
  onReload: () => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}) {
  async function flush() {
    try {
      await api('/api/queue/flush', { method: 'POST' })
      notify('Sending all queued messages now (postqueue -f). Refreshing in 2s...')
      setTimeout(onReload, 2000)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Flush failed', 'err')
    }
  }

  async function retryOne(queueId: string) {
    try {
      await api(`/api/queue/${encodeURIComponent(queueId)}/retry`, { method: 'POST' })
      notify(`Triggered immediate retry for ${queueId}`)
      setTimeout(onReload, 2000)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Retry failed', 'err')
    }
  }

  async function remove(queueId: string) {
    if (!window.confirm(`Delete queued message ${queueId}? This cannot be undone.`)) return
    try {
      await api(`/api/queue/${encodeURIComponent(queueId)}`, { method: 'DELETE' })
      notify(`Deleted ${queueId}`)
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed', 'err')
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-400">{items.length} message(s) currently in Postfix queue.</p>
        <div className="flex gap-2">
          <button onClick={onReload} className="btn-secondary">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
          <button onClick={flush} disabled={items.length === 0} className="btn-primary">
            <Send className="h-4 w-4" /> Send All Queued Now
          </button>
        </div>
      </div>

      {items.length > 0 && (
        <div className="rounded-2xl border border-amber-500/25 bg-amber-500/10 p-3.5 text-xs text-amber-100">
          <div className="flex items-start gap-2">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <span>
              <strong>Send All Queued Now</strong> forces Postfix to retry every queued email immediately. Note that if the recipient&apos;s server rejects it temporarily (for example, Gmail <code className="font-mono">452-4.2.2 over quota</code> meaning their inbox is full), it will stay queued until the remote server accepts it or you delete it.
            </span>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-[#0b1120] text-xs uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-5 py-3.5">Queue ID</th>
                <th className="px-5 py-3.5">Sender</th>
                <th className="px-5 py-3.5">Recipient &amp; Reason</th>
                <th className="px-5 py-3.5">Size</th>
                <th className="px-5 py-3.5">Queued At</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {items.map((item) => (
                <tr key={item.queue_id} className="hover:bg-slate-800/30">
                  <td className="px-5 py-3.5 font-mono text-xs text-white">{item.queue_id}</td>
                  <td className="px-5 py-3.5 font-mono text-xs text-slate-300">{item.sender}</td>
                  <td className="px-5 py-3.5">
                    {item.recipients.map((r) => (
                      <div key={r.address} className="space-y-0.5">
                        <div className="font-mono text-xs text-indigo-300">{r.address}</div>
                        {r.delay_reason && <div className="max-w-md text-[11px] text-amber-300/90">{r.delay_reason}</div>}
                      </div>
                    ))}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs text-slate-400">{Math.round(item.message_size / 1024)} KB</td>
                  <td className="px-5 py-3.5 text-xs text-slate-400">
                    {item.arrival_time ? new Date(item.arrival_time * 1000).toLocaleString() : '—'}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button onClick={() => retryOne(item.queue_id)} className="btn-secondary px-2.5 py-1.5 text-xs" title="Retry now">
                        <RotateCw className="h-3.5 w-3.5" /> Retry
                      </button>
                      <button onClick={() => remove(item.queue_id)} className="btn-danger px-2.5 py-1.5 text-xs" title="Delete queued email">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-xs text-slate-500">
                    Mail queue is empty. All deliveries are up to date.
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
