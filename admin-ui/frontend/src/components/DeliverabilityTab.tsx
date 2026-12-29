import { useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  MinusCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react'
import { api, type DeliverabilityCheck, type DeliverabilityData } from '../api'

function StatusIcon({ status }: { status: DeliverabilityCheck['status'] }) {
  if (status === 'pass') return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
  if (status === 'warn') return <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
  if (status === 'fail') return <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
  return <MinusCircle className="h-4 w-4 shrink-0 text-slate-500" />
}

function StatusBadge({ status }: { status: DeliverabilityCheck['status'] }) {
  if (status === 'pass') return <span className="badge-ok">PASS</span>
  if (status === 'warn') return <span className="badge-warn">WARN</span>
  if (status === 'fail') return <span className="badge-err">FAIL</span>
  return <span className="badge-muted">SKIP</span>
}

export function DeliverabilityTab({
  data,
  onData,
  notify,
}: {
  data: DeliverabilityData | null
  onData: (d: DeliverabilityData) => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}) {
  const [loading, setLoading] = useState(false)

  async function runAudit() {
    setLoading(true)
    try {
      const res = await api<DeliverabilityData>('/api/deliverability')
      onData(res)
      notify(`Spam check complete: ${res.score}/100 (${res.verdict})`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Deliverability audit failed', 'err')
    } finally {
      setLoading(false)
    }
  }

  function copy(text: string) {
    navigator.clipboard.writeText(text).then(() => notify('Copied fix instruction to clipboard'))
  }

  const categories = data
    ? Array.from(new Set(data.checks.map((c) => c.category)))
    : []

  const scoreRingColor = !data
    ? 'text-slate-500'
    : data.verdict_level === 'ok'
      ? 'text-emerald-400'
      : data.verdict_level === 'warn'
        ? 'text-amber-400'
        : 'text-rose-400'

  const issues = data ? data.checks.filter((c) => c.status === 'fail' || c.status === 'warn') : []

  return (
    <div className="space-y-5">
      <div className="card flex flex-wrap items-center justify-between gap-4 p-6">
        <div className="max-w-xl">
          <div className="flex items-center gap-2 text-base font-semibold text-white">
            <Sparkles className="h-4 w-4 text-indigo-400" /> Mailbox Quality &amp; Spam Risk Check
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Audits PTR/FCrDNS, SPF, DKIM key matching, DMARC policy, TLS, STARTTLS, blacklists (RBL), Spoof Protection, Fail2ban, and live bounce rates to estimate whether your emails will reach the inbox or land in spam — with step-by-step fixes.
          </p>
        </div>
        <button onClick={runAudit} disabled={loading} className="btn-primary px-5 py-2.5">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Running Checks...' : data ? 'Re-run Spam Check' : 'Check Mailbox Quality'}
        </button>
      </div>

      {!data && !loading && (
        <div className="card p-10 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-slate-600" />
          <p className="mt-3 text-sm text-slate-300">No audit run yet.</p>
          <p className="mt-1 text-xs text-slate-500">Click &ldquo;Check Mailbox Quality&rdquo; above to scan DNS, RBL blacklists, TLS, and sending reputation.</p>
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="card flex items-center gap-5 p-6">
              <div className={`flex h-24 w-24 shrink-0 flex-col items-center justify-center rounded-full border-4 border-current bg-[#0b1120] ${scoreRingColor}`}>
                <span className="font-mono text-3xl font-bold text-white">{data.score}</span>
                <span className="text-[10px] uppercase tracking-wider text-slate-400">/ 100</span>
              </div>
              <div>
                <span className={data.verdict_level === 'ok' ? 'badge-ok' : data.verdict_level === 'warn' ? 'badge-warn' : 'badge-err'}>
                  {data.verdict}
                </span>
                <p className="mt-2 text-xs leading-relaxed text-slate-300">{data.summary}</p>
              </div>
            </div>

            <div className="card grid grid-cols-2 gap-3 p-5 sm:grid-cols-4 lg:col-span-2">
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3.5 text-center">
                <div className="font-mono text-2xl font-semibold text-emerald-300">{data.counts.pass}</div>
                <div className="mt-0.5 text-xs text-slate-400">Passed</div>
              </div>
              <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3.5 text-center">
                <div className="font-mono text-2xl font-semibold text-amber-300">{data.counts.warn}</div>
                <div className="mt-0.5 text-xs text-slate-400">Warnings</div>
              </div>
              <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-3.5 text-center">
                <div className="font-mono text-2xl font-semibold text-rose-300">{data.counts.fail}</div>
                <div className="mt-0.5 text-xs text-slate-400">Critical Fails</div>
              </div>
              <div className="rounded-xl border border-slate-700/60 bg-slate-800/30 p-3.5 text-center">
                <div className="font-mono text-2xl font-semibold text-slate-300">{data.counts.skip}</div>
                <div className="mt-0.5 text-xs text-slate-400">Skipped</div>
              </div>
            </div>
          </div>

          {issues.length > 0 && (
            <div className="card border-amber-500/30 bg-amber-500/5 p-5">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-amber-200">
                <Wrench className="h-4 w-4" /> Recommended Fixes ({issues.length})
              </div>
              <div className="space-y-3">
                {issues.map((c) => (
                  <div key={c.id} className="rounded-xl border border-slate-800 bg-[#0b1120] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <StatusIcon status={c.status} />
                        <span className="text-xs font-semibold text-white">{c.title}</span>
                        <span className="badge-muted font-mono text-[10px]">{c.domain}</span>
                      </div>
                      <StatusBadge status={c.status} />
                    </div>
                    <p className="mt-1.5 font-mono text-[11px] text-slate-400">{c.detail}</p>
                    {c.fix && (
                      <div className="mt-2 flex items-start justify-between gap-2 rounded-lg border border-indigo-500/20 bg-indigo-500/10 p-2.5 text-xs text-indigo-100">
                        <span><strong>How to fix:</strong> {c.fix}</span>
                        <button onClick={() => copy(c.fix)} className="shrink-0 text-indigo-300 hover:text-white" title="Copy">
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {categories.map((cat) => (
              <div key={cat} className="card space-y-2.5 p-5">
                <h3 className="text-sm font-semibold text-white">{cat}</h3>
                {data.checks
                  .filter((c) => c.category === cat)
                  .map((c) => (
                    <div key={c.id} className="rounded-xl border border-slate-800/80 bg-[#0b1120] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <StatusIcon status={c.status} />
                          <span className="text-xs font-medium text-white">{c.title}</span>
                        </div>
                        <StatusBadge status={c.status} />
                      </div>
                      <p className="mt-1 break-all font-mono text-[11px] text-slate-400">{c.detail}</p>
                    </div>
                  ))}
              </div>
            ))}
          </div>

          <div className="card flex flex-wrap items-center justify-between gap-3 p-4 text-xs text-slate-400">
            <span>
              Want a live inbox placement score too? Send a real test email to a free grader:
            </span>
            <div className="flex flex-wrap gap-3">
              <a
                href="https://www.mail-tester.com/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200"
              >
                mail-tester.com <ExternalLink className="h-3 w-3" />
              </a>
              <a
                href="https://postmaster.google.com/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200"
              >
                Google Postmaster Tools <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
