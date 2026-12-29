import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Search } from 'lucide-react'
import { api } from '../api'

function lineColor(line: string): string {
  const l = line.toLowerCase()
  if (l.includes('error') || l.includes('failed') || l.includes('bounced') || l.includes('reject')) return 'text-rose-300'
  if (l.includes('warn') || l.includes('deferred')) return 'text-amber-300'
  if (l.includes('status=sent') || l.includes('logged in') || l.includes('stored mail')) return 'text-emerald-300'
  return 'text-slate-300'
}

export function LogsTab() {
  const [source, setSource] = useState<'mail' | 'rspamd'>('mail')
  const [count, setCount] = useState(200)
  const [query, setQuery] = useState('')
  const [lines, setLines] = useState<string[]>([])
  const [auto, setAuto] = useState(false)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api<{ lines: string[] }>(
        `/api/logs?source=${source}&lines=${count}&q=${encodeURIComponent(query)}`,
      )
      setLines(res.lines)
    } finally {
      setLoading(false)
    }
  }, [source, count, query])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!auto) return
    const id = setInterval(load, 5000)
    return () => clearInterval(id)
  }, [auto, load])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-xl border border-slate-800 bg-[#0b1120] p-1">
          <button
            onClick={() => setSource('mail')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${source === 'mail' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'}`}
          >
            mail.log
          </button>
          <button
            onClick={() => setSource('rspamd')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${source === 'rspamd' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'}`}
          >
            rspamd.log
          </button>
        </div>

        <div className="relative min-w-[200px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input className="input pl-9 py-2 text-xs" placeholder="Filter logs (e.g. gmail, SASL, error)..." value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>

        <select className="input w-28 py-2 text-xs" value={count} onChange={(e) => setCount(Number(e.target.value))}>
          <option value={100}>100 lines</option>
          <option value={200}>200 lines</option>
          <option value={500}>500 lines</option>
        </select>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="rounded accent-indigo-500" />
          Auto (5s)
        </label>

        <button onClick={load} disabled={loading} className="btn-secondary py-2 text-xs">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="card overflow-hidden bg-[#060a12]">
        <div className="max-h-[65vh] overflow-auto p-4 font-mono text-[11px] leading-relaxed">
          {lines.length === 0 ? (
            <div className="py-8 text-center text-slate-500">No log lines match the current filter.</div>
          ) : (
            lines.map((ln, idx) => (
              <div key={idx} className={`whitespace-pre-wrap break-all py-0.5 ${lineColor(ln)}`}>
                {ln}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
