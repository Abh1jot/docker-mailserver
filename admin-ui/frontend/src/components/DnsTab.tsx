import { useState, type FormEvent } from 'react'
import { CheckCircle2, Copy, Globe, Key, Plus, RefreshCw, XCircle } from 'lucide-react'
import { api, type DnsData } from '../api'
import { Modal } from './Modal'

function RecordRow({
  label,
  ok,
  value,
  onCopy,
}: {
  label: string
  ok: boolean
  value: string
  onCopy: (text: string) => void
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-800/80 bg-[#0b1120] p-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          {ok ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" /> : <XCircle className="h-4 w-4 shrink-0 text-rose-400" />}
          <span className="text-xs font-semibold text-white">{label}</span>
          <span className={ok ? 'badge-ok' : 'badge-err'}>{ok ? 'Valid' : 'Issue'}</span>
        </div>
        <p className="mt-1.5 break-all font-mono text-[11px] text-slate-400">{value || 'Not published in DNS'}</p>
      </div>
      {value && (
        <button onClick={() => onCopy(value)} className="btn-secondary shrink-0 px-2 py-1.5 text-xs" title="Copy value">
          <Copy className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
}

export function DnsTab({
  data,
  loading,
  onReload,
  notify,
}: {
  data: DnsData | null
  loading: boolean
  onReload: () => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}) {
  const [genOpen, setGenOpen] = useState(false)
  const [domain, setDomain] = useState('')
  const [selector, setSelector] = useState('mail')
  const [busy, setBusy] = useState(false)
  const [genRecord, setGenRecord] = useState('')

  function copy(text: string) {
    navigator.clipboard.writeText(text).then(() => notify('Copied to clipboard'))
  }

  async function handleGen(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const res = await api<{ dns_record: string }>('/api/dkim/generate', {
        method: 'POST',
        body: JSON.stringify({ domain, selector }),
      })
      setGenRecord(res.dns_record)
      notify(`DKIM key generated for ${domain}`)
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to generate DKIM key', 'err')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-400">Live verification of A, PTR, MX, SPF, DMARC, and Rspamd DKIM keys.</p>
        <div className="flex gap-2">
          <button onClick={onReload} disabled={loading} className="btn-secondary">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Re-check DNS
          </button>
          <button
            onClick={() => {
              setGenRecord('')
              setGenOpen(true)
            }}
            className="btn-primary"
          >
            <Plus className="h-4 w-4" /> Generate DKIM
          </button>
        </div>
      </div>

      {data && (
        <>
          <div className="card p-5">
            <div className="mb-3 flex items-center gap-2 text-sm font-medium text-white">
              <Globe className="h-4 w-4 text-cyan-400" /> Host Identity · {data.mail_hostname}
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <RecordRow label="A Record" ok={data.a_records.length > 0} value={data.a_records.join(', ')} onCopy={copy} />
              <RecordRow label={`PTR (${data.public_ip || '?'})`} ok={data.ptr_ok} value={data.ptr_records.join(', ')} onCopy={copy} />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {data.domains.map((d) => (
              <div key={d.domain} className="card space-y-3 p-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Key className="h-4 w-4 text-indigo-400" />
                    <h3 className="font-mono text-sm font-semibold text-white">{d.domain}</h3>
                  </div>
                  <span className="badge-muted font-mono">selector: {d.selector}</span>
                </div>
                <RecordRow label="MX" ok={d.mx_ok} value={d.mx.join(', ')} onCopy={copy} />
                <RecordRow label="SPF" ok={d.spf_ok} value={d.spf} onCopy={copy} />
                <RecordRow label="DMARC" ok={d.dmarc_ok} value={d.dmarc} onCopy={copy} />
                <RecordRow
                  label="DKIM (live matches local key)"
                  ok={d.dkim_ok}
                  value={d.dkim_dns || d.dkim_local}
                  onCopy={copy}
                />
              </div>
            ))}
          </div>
        </>
      )}

      <Modal open={genOpen} title="Generate Rspamd DKIM Key" onClose={() => setGenOpen(false)}>
        <form onSubmit={handleGen} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs text-slate-300">Domain</label>
            <input className="input font-mono text-xs" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} required />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-slate-300">Selector</label>
            <input className="input font-mono text-xs" value={selector} onChange={(e) => setSelector(e.target.value)} required />
          </div>
          {genRecord && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-medium text-emerald-300">Add this TXT record to DNS:</span>
                <button type="button" onClick={() => copy(genRecord)} className="text-xs text-emerald-200 underline">
                  Copy
                </button>
              </div>
              <pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-slate-200">{genRecord}</pre>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setGenOpen(false)} className="btn-secondary">Close</button>
            <button type="submit" disabled={busy} className="btn-primary">{busy ? 'Generating...' : 'Generate Key'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
