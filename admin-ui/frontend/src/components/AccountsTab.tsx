import { useState, type FormEvent } from 'react'
import { HardDrive, KeyRound, Plus, RefreshCw, Search, Trash2 } from 'lucide-react'
import { api, generateStrongPassword, type AccountItem } from '../api'
import { Modal } from './Modal'

export function AccountsTab({
  accounts,
  onReload,
  notify,
}: {
  accounts: AccountItem[]
  onReload: () => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}) {
  const [search, setSearch] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [pwTarget, setPwTarget] = useState<string | null>(null)
  const [quotaTarget, setQuotaTarget] = useState<AccountItem | null>(null)

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [quota, setQuota] = useState('')
  const [busy, setBusy] = useState(false)

  const filtered = accounts.filter(
    (a) => a.email.toLowerCase().includes(search.toLowerCase()) || a.domain.toLowerCase().includes(search.toLowerCase()),
  )

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      await api('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({ email, password, quota: quota.trim() || null }),
      })
      notify(`Created ${email}`)
      setCreateOpen(false)
      setEmail('')
      setPassword('')
      setQuota('')
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create mailbox', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function handleUpdatePassword(e: FormEvent) {
    e.preventDefault()
    if (!pwTarget) return
    setBusy(true)
    try {
      await api(`/api/accounts/${encodeURIComponent(pwTarget)}/password`, {
        method: 'PUT',
        body: JSON.stringify({ password }),
      })
      notify(`Password updated for ${pwTarget}`)
      setPwTarget(null)
      setPassword('')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update password', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function handleQuota(e: FormEvent) {
    e.preventDefault()
    if (!quotaTarget) return
    setBusy(true)
    try {
      await api(`/api/accounts/${encodeURIComponent(quotaTarget.email)}/quota`, {
        method: 'PUT',
        body: JSON.stringify({ quota }),
      })
      notify(`Quota updated for ${quotaTarget.email}`)
      setQuotaTarget(null)
      setQuota('')
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update quota', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(target: string) {
    if (!window.confirm(`Delete mailbox "${target}"? Existing Maildir files stay on disk until manually removed.`)) return
    try {
      await api(`/api/accounts/${encodeURIComponent(target)}`, { method: 'DELETE' })
      notify(`Deleted ${target}`)
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to delete mailbox', 'err')
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            className="input pl-9"
            placeholder="Search mailboxes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <button
          onClick={() => {
            setPassword(generateStrongPassword())
            setCreateOpen(true)
          }}
          className="btn-primary"
        >
          <Plus className="h-4 w-4" /> New Mailbox
        </button>
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-[#0b1120] text-xs uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-5 py-3.5">Email Address</th>
                <th className="px-5 py-3.5">Domain</th>
                <th className="px-5 py-3.5">Used</th>
                <th className="px-5 py-3.5">Quota</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filtered.map((a) => (
                <tr key={a.email} className="transition hover:bg-slate-800/30">
                  <td className="px-5 py-3.5 font-mono text-xs font-medium text-white">{a.email}</td>
                  <td className="px-5 py-3.5 text-xs text-slate-400">{a.domain}</td>
                  <td className="px-5 py-3.5 font-mono text-xs text-slate-200">{a.used}</td>
                  <td className="px-5 py-3.5 font-mono text-xs">
                    {a.quota === '~' ? <span className="badge-muted">Unlimited</span> : <span className="badge-ok">{a.quota} ({a.percent})</span>}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => {
                          setQuotaTarget(a)
                          setQuota(a.quota === '~' ? '' : a.quota)
                        }}
                        className="btn-secondary px-2.5 py-1.5 text-xs"
                        title="Set quota"
                      >
                        <HardDrive className="h-3.5 w-3.5" /> Quota
                      </button>
                      <button
                        onClick={() => {
                          setPwTarget(a.email)
                          setPassword(generateStrongPassword())
                        }}
                        className="btn-secondary px-2.5 py-1.5 text-xs"
                        title="Reset password"
                      >
                        <KeyRound className="h-3.5 w-3.5" /> Password
                      </button>
                      <button
                        onClick={() => handleDelete(a.email)}
                        className="btn-danger px-2.5 py-1.5 text-xs"
                        title="Delete mailbox"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                    No matching mailboxes found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={createOpen} title="Create Mailbox" onClose={() => setCreateOpen(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs text-slate-300">Email Address</label>
            <input className="input" placeholder="hello@azioncloud.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs text-slate-300">Password</label>
              <button
                type="button"
                onClick={() => setPassword(generateStrongPassword())}
                className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300"
              >
                <RefreshCw className="h-3 w-3" /> Generate
              </button>
            </div>
            <input className="input font-mono text-xs" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-slate-300">Quota (optional, e.g. 500M or 2G)</label>
            <input className="input font-mono text-xs" placeholder="Unlimited if empty" value={quota} onChange={(e) => setQuota(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="btn-primary">{busy ? 'Creating...' : 'Create Mailbox'}</button>
          </div>
        </form>
      </Modal>

      <Modal open={!!pwTarget} title={`Reset Password · ${pwTarget}`} onClose={() => setPwTarget(null)}>
        <form onSubmit={handleUpdatePassword} className="space-y-4">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs text-slate-300">New Password</label>
              <button
                type="button"
                onClick={() => setPassword(generateStrongPassword())}
                className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300"
              >
                <RefreshCw className="h-3 w-3" /> Generate
              </button>
            </div>
            <input className="input font-mono text-xs" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPwTarget(null)} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="btn-primary">{busy ? 'Updating...' : 'Update Password'}</button>
          </div>
        </form>
      </Modal>

      <Modal open={!!quotaTarget} title={`Set Quota · ${quotaTarget?.email}`} onClose={() => setQuotaTarget(null)}>
        <form onSubmit={handleQuota} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs text-slate-300">Quota (e.g. 500M, 2G, or leave blank for unlimited)</label>
            <input className="input font-mono text-xs" placeholder="Unlimited" value={quota} onChange={(e) => setQuota(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setQuotaTarget(null)} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="btn-primary">{busy ? 'Saving...' : 'Save Quota'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
