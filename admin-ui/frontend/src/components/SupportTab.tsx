import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  Bell,
  BellRing,
  CheckCircle2,
  MailOpen,
  Plus,
  RefreshCw,
  RotateCw,
  Send,
  Star,
  Trash2,
} from 'lucide-react'
import { api, type NotificationChannel, type SupportMailboxItem, type SupportState } from '../api'
import { Modal } from './Modal'

export function SupportTab({
  notify,
  onOpenMailbox,
}: {
  notify: (msg: string, kind?: 'ok' | 'err') => void
  onOpenMailbox: (email: string) => void
}) {
  const [state, setState] = useState<SupportState | null>(null)
  const [loading, setLoading] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [browserPerm, setBrowserPerm] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  )

  const [name, setName] = useState('')
  const [ctype, setCtype] = useState<'discord' | 'telegram' | 'webhook' | 'email'>('discord')
  const [webhookUrl, setWebhookUrl] = useState('')
  const [botToken, setBotToken] = useState('')
  const [chatId, setChatId] = useState('')
  const [secret, setSecret] = useState('')
  const [toEmail, setToEmail] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api<SupportState>('/api/support')
      setState(res)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load support settings', 'err')
    } finally {
      setLoading(false)
    }
  }, [notify])

  useEffect(() => {
    load()
  }, [load])

  async function toggleSupport(mb: SupportMailboxItem, nextSupport: boolean, nextNotify: boolean) {
    try {
      await api('/api/support/mailbox', {
        method: 'PUT',
        body: JSON.stringify({
          email: mb.email,
          enabled: nextSupport,
          notify_enabled: nextNotify,
          label: mb.label,
        }),
      })
      notify(
        nextSupport
          ? `${mb.email} marked as Support (alerts ${nextNotify ? 'ON' : 'OFF'})`
          : `${mb.email} unmarked as Support`,
      )
      load()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Update failed', 'err')
    }
  }

  async function createChannel(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const config =
        ctype === 'discord'
          ? { webhook_url: webhookUrl.trim() }
          : ctype === 'telegram'
            ? { bot_token: botToken.trim(), chat_id: chatId.trim() }
            : ctype === 'webhook'
              ? { url: webhookUrl.trim(), secret: secret.trim() }
              : { to_email: toEmail.trim() }
      await api('/api/support/channels', {
        method: 'POST',
        body: JSON.stringify({ name, type: ctype, config, enabled: true }),
      })
      notify(`Added notification channel "${name}"`)
      setAddOpen(false)
      setName('')
      setWebhookUrl('')
      setBotToken('')
      setChatId('')
      setSecret('')
      setToEmail('')
      load()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to add channel', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function testChannel(ch: NotificationChannel) {
    try {
      await api(`/api/support/channels/${ch.id}/test`, { method: 'POST' })
      notify(`Test notification sent to "${ch.name}"!`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Test failed', 'err')
    }
  }

  async function toggleChannel(ch: NotificationChannel) {
    await api(`/api/support/channels/${ch.id}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: !ch.enabled }),
    })
    load()
  }

  async function removeChannel(ch: NotificationChannel) {
    if (!window.confirm(`Delete channel "${ch.name}"?`)) return
    await api(`/api/support/channels/${ch.id}`, { method: 'DELETE' })
    notify('Channel removed')
    load()
  }

  async function retryDelivery(id: number) {
    await api(`/api/support/deliveries/${id}/retry`, { method: 'POST' })
    notify('Queued notification for immediate retry')
    setTimeout(load, 2000)
  }

  async function requestBrowserNotif() {
    if (typeof Notification === 'undefined') return
    const p = await Notification.requestPermission()
    setBrowserPerm(p)
    if (p === 'granted') notify('Browser desktop notifications enabled!')
  }

  if (!state) {
    return <div className="card p-8 text-center text-xs text-slate-400">Loading support mailboxes...</div>
  }

  return (
    <div className="space-y-5">
      <div className="card flex flex-wrap items-center justify-between gap-3 p-5">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <BellRing className="h-4 w-4 text-amber-400" /> Guaranteed Support Mailbox Alerts
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Checked every 8 seconds with persistent SQLite tracking and automatic retries (up to 25 attempts with backoff) so notifications are never skipped — even across container restarts.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {browserPerm !== 'granted' && browserPerm !== 'unsupported' && (
            <button onClick={requestBrowserNotif} className="btn-secondary text-xs">
              <Bell className="h-3.5 w-3.5" /> Enable Browser Alerts
            </button>
          )}
          {browserPerm === 'granted' && <span className="badge-ok">Browser Alerts ON</span>}
          <button onClick={load} disabled={loading} className="btn-secondary text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Mark Support Mailboxes */}
      <div className="card p-5">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium text-white">
          <Star className="h-4 w-4 text-amber-400" /> Support Mailboxes
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {state.mailboxes.map((mb) => (
            <div key={mb.email} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0b1120] p-3.5">
              <div>
                <div className="flex items-center gap-2 font-mono text-xs font-medium text-white">
                  {mb.is_support && <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />}
                  {mb.email}
                  {mb.unread_count > 0 && <span className="badge-err font-mono text-[10px]">{mb.unread_count} unread</span>}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {mb.is_support
                    ? `Watching new mail · Alerts ${mb.notify_enabled ? 'enabled' : 'muted'}`
                    : 'Regular mailbox (not sending alerts)'}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button onClick={() => onOpenMailbox(mb.email)} className="btn-secondary px-2.5 py-1 text-[11px]">
                  <MailOpen className="h-3 w-3" /> Read
                </button>
                <button
                  onClick={() => toggleSupport(mb, !mb.is_support, true)}
                  className={mb.is_support ? 'btn-primary px-2.5 py-1 text-[11px]' : 'btn-secondary px-2.5 py-1 text-[11px]'}
                >
                  {mb.is_support ? 'Support ✓' : 'Mark Support'}
                </button>
                {mb.is_support && (
                  <button
                    onClick={() => toggleSupport(mb, true, !mb.notify_enabled)}
                    className="btn-secondary px-2.5 py-1 text-[11px]"
                  >
                    <Bell className={`h-3 w-3 ${mb.notify_enabled ? 'text-emerald-400' : 'text-slate-500'}`} />
                    {mb.notify_enabled ? 'Alerts ON' : 'Alerts OFF'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Notification Channels */}
      <div className="card p-5">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <Send className="h-4 w-4 text-indigo-400" /> Notification Channels ({state.channels.length})
          </div>
          <button onClick={() => setAddOpen(true)} className="btn-primary py-1.5 text-xs">
            <Plus className="h-3.5 w-3.5" /> Add Channel
          </button>
        </div>

        {state.channels.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            No external channels yet. Add Discord, Telegram, Email Alert, or a custom Webhook so you never miss a support email even when this dashboard is closed.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {state.channels.map((ch) => (
              <div key={ch.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0b1120] p-3.5">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-white">{ch.name}</span>
                    <span className="badge-muted uppercase text-[10px]">{ch.type}</span>
                    <span className={ch.enabled ? 'badge-ok text-[10px]' : 'badge-muted text-[10px]'}>
                      {ch.enabled ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[10px] text-slate-500">
                    {ch.config.to_email || ch.config.chat_id || ch.config.webhook_url || ch.config.url || ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button onClick={() => testChannel(ch)} className="btn-secondary px-2 py-1 text-[11px]">Test</button>
                  <button onClick={() => toggleChannel(ch)} className="btn-secondary px-2 py-1 text-[11px]">
                    {ch.enabled ? 'Mute' : 'Enable'}
                  </button>
                  <button onClick={() => removeChannel(ch)} className="btn-danger px-2 py-1 text-[11px]">
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Guaranteed Delivery Log */}
      <div className="card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" /> Notification Delivery Log
          </div>
          <div className="flex gap-2 text-xs">
            <span className={state.pending_count > 0 ? 'badge-warn' : 'badge-ok'}>{state.pending_count} pending retry</span>
            {state.failed_count > 0 && <span className="badge-err">{state.failed_count} failed</span>}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 uppercase tracking-wider text-slate-400">
              <tr>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Mailbox</th>
                <th className="py-2 pr-3">From / Subject</th>
                <th className="py-2 pr-3">Channel</th>
                <th className="py-2 pr-3">Tries</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {state.deliveries.map((d) => (
                <tr key={d.id}>
                  <td className="py-2.5 pr-3">
                    <span className={d.status === 'sent' ? 'badge-ok' : d.status === 'pending' ? 'badge-warn' : 'badge-err'}>
                      {d.status}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-white">{d.mailbox}</td>
                  <td className="py-2.5 pr-3">
                    <div className="text-slate-200">{d.subject}</div>
                    <div className="font-mono text-[10px] text-slate-500">{d.from_addr}</div>
                    {d.last_error && <div className="text-[10px] text-rose-300">{d.last_error}</div>}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-400">{d.channel_name || `#${d.channel_id}`}</td>
                  <td className="py-2.5 pr-3 font-mono text-slate-400">{d.attempts}</td>
                  <td className="py-2.5 text-right">
                    {d.status !== 'sent' && (
                      <button onClick={() => retryDelivery(d.id)} className="btn-secondary px-2 py-1 text-[11px]">
                        <RotateCw className="h-3 w-3" /> Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {state.deliveries.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    No support notifications sent yet. Mark a mailbox as Support and add a channel above.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={addOpen} title="Add Notification Channel" onClose={() => setAddOpen(false)}>
        <form onSubmit={createChannel} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-xs text-slate-300">Label</label>
            <input className="input text-xs" placeholder="e.g. Support Discord" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-300">Channel Type</label>
            <select className="input text-xs" value={ctype} onChange={(e) => setCtype(e.target.value as typeof ctype)}>
              <option value="discord">Discord Webhook</option>
              <option value="telegram">Telegram Bot</option>
              <option value="email">Email Alert (to Gmail / personal inbox)</option>
              <option value="webhook">Custom Webhook (JSON POST)</option>
            </select>
          </div>
          {ctype === 'discord' && (
            <div>
              <label className="mb-1 block text-xs text-slate-300">Discord Webhook URL</label>
              <input className="input font-mono text-xs" placeholder="https://discord.com/api/webhooks/..." value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} required />
            </div>
          )}
          {ctype === 'telegram' && (
            <>
              <div>
                <label className="mb-1 block text-xs text-slate-300">Bot Token</label>
                <input className="input font-mono text-xs" placeholder="123456:ABC..." value={botToken} onChange={(e) => setBotToken(e.target.value)} required />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">Chat ID</label>
                <input className="input font-mono text-xs" placeholder="e.g. -100123456789" value={chatId} onChange={(e) => setChatId(e.target.value)} required />
              </div>
            </>
          )}
          {ctype === 'email' && (
            <div>
              <label className="mb-1 block text-xs text-slate-300">Send Alerts To Email</label>
              <input type="email" className="input font-mono text-xs" placeholder="you@gmail.com" value={toEmail} onChange={(e) => setToEmail(e.target.value)} required />
            </div>
          )}
          {ctype === 'webhook' && (
            <>
              <div>
                <label className="mb-1 block text-xs text-slate-300">Webhook URL</label>
                <input className="input font-mono text-xs" placeholder="https://..." value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} required />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">Secret Header (optional)</label>
                <input className="input font-mono text-xs" placeholder="X-Webhook-Secret value" value={secret} onChange={(e) => setSecret(e.target.value)} />
              </div>
            </>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAddOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="btn-primary">{busy ? 'Saving...' : 'Add Channel'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
