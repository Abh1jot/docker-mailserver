import { useState, type FormEvent } from 'react'
import { ArrowRight, Plus, Trash2 } from 'lucide-react'
import { api, type AliasItem } from '../api'
import { Modal } from './Modal'

export function AliasesTab({
  aliases,
  onReload,
  notify,
}: {
  aliases: AliasItem[]
  onReload: () => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}) {
  const [open, setOpen] = useState(false)
  const [alias, setAlias] = useState('')
  const [recipient, setRecipient] = useState('')
  const [busy, setBusy] = useState(false)

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      await api('/api/aliases', {
        method: 'POST',
        body: JSON.stringify({ alias, recipient }),
      })
      notify(`Alias ${alias} → ${recipient} created`)
      setOpen(false)
      setAlias('')
      setRecipient('')
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create alias', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(item: AliasItem) {
    if (!window.confirm(`Remove alias ${item.alias} → ${item.recipient}?`)) return
    try {
      await api(`/api/aliases?alias=${encodeURIComponent(item.alias)}&recipient=${encodeURIComponent(item.recipient)}`, {
        method: 'DELETE',
      })
      notify('Alias removed')
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to remove alias', 'err')
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-400">
          Forward addresses or catch-all domains (<code className="font-mono text-slate-300">@domain.com</code>) via <code className="font-mono text-slate-300">postfix-virtual.cf</code>.
        </p>
        <button onClick={() => setOpen(true)} className="btn-primary">
          <Plus className="h-4 w-4" /> New Alias
        </button>
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-[#0b1120] text-xs uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-5 py-3.5">Alias</th>
                <th className="px-5 py-3.5" />
                <th className="px-5 py-3.5">Destination</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {aliases.map((item) => (
                <tr key={`${item.alias}-${item.recipient}`} className="transition hover:bg-slate-800/30">
                  <td className="px-5 py-3.5 font-mono text-xs text-white">{item.alias}</td>
                  <td className="px-2 py-3.5 text-slate-500">
                    <ArrowRight className="h-3.5 w-3.5" />
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs text-indigo-300">{item.recipient}</td>
                  <td className="px-5 py-3.5 text-right">
                    <button onClick={() => handleDelete(item)} className="btn-danger px-2.5 py-1.5 text-xs">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {aliases.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-5 py-10 text-center text-xs text-slate-500">
                    No aliases configured yet. Click &ldquo;New Alias&rdquo; to add one.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={open} title="Create Alias" onClose={() => setOpen(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs text-slate-300">Alias (or @domain.com for catch-all)</label>
            <input className="input font-mono text-xs" placeholder="postmaster@azioncloud.com" value={alias} onChange={(e) => setAlias(e.target.value)} required />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-slate-300">Destination Mailbox</label>
            <input className="input font-mono text-xs" placeholder="support@azioncloud.com" value={recipient} onChange={(e) => setRecipient(e.target.value)} required />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="btn-primary">{busy ? 'Saving...' : 'Create Alias'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
