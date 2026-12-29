import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  Archive,
  CheckCircle2,
  Download,
  Inbox,
  MailOpen,
  Paperclip,
  RefreshCw,
  Reply,
  Search,
  Send,
  Star,
} from 'lucide-react'
import { api, type MailDetail, type MailMailbox, type MailSummary } from '../api'

function extractEmail(raw: string): string {
  const m = raw.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/)
  return m ? m[1] : raw
}

export function InboxTab({
  notify,
  initialMailbox,
}: {
  notify: (msg: string, kind?: 'ok' | 'err') => void
  initialMailbox?: string
}) {
  const [mailboxes, setMailboxes] = useState<MailMailbox[]>([])
  const [selectedBox, setSelectedBox] = useState<string>(initialMailbox || '__all_sent__')
  const [folder, setFolder] = useState<'inbox' | 'sent' | 'junk' | 'trash'>('inbox')
  const [query, setQuery] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [messages, setMessages] = useState<MailSummary[]>([])
  const [loadingList, setLoadingList] = useState(false)

  const [active, setActive] = useState<MailDetail | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html')

  const [replyOpen, setReplyOpen] = useState(false)
  const [replyFrom, setReplyFrom] = useState('')
  const [replyTo, setReplyTo] = useState('')
  const [replySubject, setReplySubject] = useState('')
  const [replyBody, setReplyBody] = useState('')
  const [sending, setSending] = useState(false)

  const loadMailboxes = useCallback(async () => {
    const res = await api<{ mailboxes: MailMailbox[] }>('/api/mail/mailboxes')
    setMailboxes(res.mailboxes)
  }, [])

  const loadMessages = useCallback(async () => {
    setLoadingList(true)
    try {
      const qs = new URLSearchParams({
        mailbox: selectedBox,
        folder: selectedBox === '__all_sent__' ? 'inbox' : folder,
        q: query,
        unread_only: String(unreadOnly),
        limit: '100',
      })
      const res = await api<{ items: MailSummary[] }>(`/api/mail/messages?${qs.toString()}`)
      setMessages(res.items)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load messages', 'err')
    } finally {
      setLoadingList(false)
    }
  }, [selectedBox, folder, query, unreadOnly, notify])

  useEffect(() => {
    loadMailboxes().catch(() => {})
  }, [loadMailboxes])

  useEffect(() => {
    if (initialMailbox) {
      setSelectedBox(initialMailbox)
      setFolder('inbox')
    }
  }, [initialMailbox])

  useEffect(() => {
    loadMessages()
  }, [loadMessages])

  async function openMessage(msg: MailSummary) {
    setLoadingDetail(true)
    setReplyOpen(false)
    try {
      const qs = new URLSearchParams({
        mailbox: msg.mailbox,
        folder: msg.folder,
        filename: msg.filename,
      })
      const d = await api<MailDetail>(`/api/mail/message?${qs.toString()}`)
      setActive(d)
      setViewMode(d.html_body ? 'html' : 'text')
      setMessages((cur) =>
        cur.map((m) => (m.filename === msg.filename && m.mailbox === msg.mailbox ? { ...m, is_read: true } : m)),
      )
      loadMailboxes().catch(() => {})
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to open email', 'err')
    } finally {
      setLoadingDetail(false)
    }
  }

  function startReply() {
    if (!active) return
    const defaultFrom =
      selectedBox !== '__all_sent__'
        ? selectedBox
        : extractEmail(active.from) || mailboxes[0]?.email || 'support@azioncloud.com'
    const defaultTo =
      selectedBox === '__all_sent__'
        ? extractEmail(active.to)
        : extractEmail(active.reply_to || active.from)
    const subj = active.subject.toLowerCase().startsWith('re:') ? active.subject : `Re: ${active.subject}`
    const quoted = active.text_body
      ? `\n\n--- On ${new Date(active.date_iso).toLocaleString()}, ${active.from} wrote:\n> ${active.text_body.slice(0, 1500).replace(/\n/g, '\n> ')}`
      : ''
    setReplyFrom(defaultFrom)
    setReplyTo(defaultTo)
    setReplySubject(subj)
    setReplyBody(quoted)
    setReplyOpen(true)
  }

  async function sendReply(e: FormEvent) {
    e.preventDefault()
    if (!active) return
    setSending(true)
    try {
      await api('/api/mail/reply', {
        method: 'POST',
        body: JSON.stringify({
          from_addr: replyFrom,
          to_addr: replyTo,
          subject: replySubject,
          body: replyBody,
          in_reply_to: active.message_id,
          references: [active.references, active.message_id].filter(Boolean).join(' '),
          source_mailbox: active.mailbox,
          source_filename: active.filename,
        }),
      })
      notify(`Reply sent from ${replyFrom} to ${replyTo}`)
      setReplyOpen(false)
      setActive({ ...active, replied_at: new Date().toISOString() })
      loadMessages()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to send reply', 'err')
    } finally {
      setSending(false)
    }
  }

  async function toggleUnread() {
    if (!active) return
    const next = !active.is_read
    await api('/api/mail/mark-read', {
      method: 'POST',
      body: JSON.stringify({ mailbox: active.mailbox, filename: active.filename, is_read: next }),
    })
    setActive({ ...active, is_read: next })
    setMessages((cur) =>
      cur.map((m) => (m.filename === active.filename && m.mailbox === active.mailbox ? { ...m, is_read: next } : m)),
    )
    loadMailboxes().catch(() => {})
  }

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      {/* Mailbox Picker */}
      <div className="card space-y-1 p-3 xl:col-span-3">
        <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Archive &amp; Mailboxes
        </div>
        <button
          onClick={() => {
            setSelectedBox('__all_sent__')
            setActive(null)
          }}
          className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium transition ${
            selectedBox === '__all_sent__'
              ? 'bg-indigo-600/20 text-indigo-300 ring-1 ring-inset ring-indigo-500/30'
              : 'text-slate-300 hover:bg-slate-800/60'
          }`}
        >
          <span className="flex items-center gap-2">
            <Archive className="h-3.5 w-3.5" /> All Sent Archive
          </span>
        </button>

        <div className="my-2 border-t border-slate-800/80" />

        {mailboxes.map((mb) => (
          <button
            key={mb.email}
            onClick={() => {
              setSelectedBox(mb.email)
              setFolder('inbox')
              setActive(null)
            }}
            className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition ${
              selectedBox === mb.email
                ? 'bg-indigo-600/20 text-indigo-300 ring-1 ring-inset ring-indigo-500/30'
                : 'text-slate-300 hover:bg-slate-800/60'
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 truncate font-mono text-[11px]">
                {mb.is_support && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />}
                <span className="truncate">{mb.email}</span>
              </div>
              {mb.is_support && (
                <div className="mt-0.5 text-[10px] text-amber-300/80">
                  Support {mb.notify_enabled ? '· Alerts ON' : '· Alerts OFF'}
                </div>
              )}
            </div>
            {mb.unread_count > 0 && (
              <span className="rounded-full bg-rose-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-300">
                {mb.unread_count}
              </span>
            )}
          </button>
        ))}

        {selectedBox !== '__all_sent__' && (
          <>
            <div className="my-2 border-t border-slate-800/80" />
            <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Folder</div>
            <div className="grid grid-cols-2 gap-1.5">
              {(['inbox', 'sent', 'junk', 'trash'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => {
                    setFolder(f)
                    setActive(null)
                  }}
                  className={`rounded-lg px-2.5 py-1.5 text-xs capitalize transition ${
                    folder === f ? 'bg-slate-700 text-white' : 'bg-slate-900/60 text-slate-400 hover:text-white'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Message List */}
      <div className="card flex flex-col overflow-hidden xl:col-span-4">
        <div className="space-y-2 border-b border-slate-800 p-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                className="input py-1.5 pl-8 text-xs"
                placeholder="Search subject, sender, body..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <button onClick={loadMessages} disabled={loadingList} className="btn-secondary p-2">
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={(e) => setUnreadOnly(e.target.checked)}
              className="rounded accent-indigo-500"
            />
            Unread only
          </label>
        </div>

        <div className="max-h-[68vh] flex-1 divide-y divide-slate-800/70 overflow-y-auto">
          {messages.map((m) => {
            const isSel = active?.filename === m.filename && active?.mailbox === m.mailbox
            return (
              <button
                key={`${m.mailbox}-${m.folder}-${m.filename}`}
                onClick={() => openMessage(m)}
                className={`block w-full px-3.5 py-3 text-left transition ${
                  isSel ? 'bg-indigo-600/15' : 'hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={`truncate font-mono text-[11px] ${m.is_read ? 'text-slate-400' : 'font-semibold text-white'}`}>
                    {selectedBox === '__all_sent__' ? m.to : m.from}
                  </span>
                  <span className="shrink-0 text-[10px] text-slate-500">
                    {new Date(m.timestamp * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                  </span>
                </div>
                <div className={`mt-1 flex items-center gap-1.5 truncate text-xs ${m.is_read ? 'text-slate-300' : 'font-semibold text-white'}`}>
                  {!m.is_read && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />}
                  <span className="truncate">{m.subject}</span>
                  {m.replied_at && <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />}
                </div>
                <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">{m.snippet || '—'}</p>
              </button>
            )
          })}
          {messages.length === 0 && (
            <div className="px-4 py-12 text-center text-xs text-slate-500">
              <Inbox className="mx-auto mb-2 h-6 w-6 text-slate-600" />
              {selectedBox === '__all_sent__'
                ? 'No archived sent messages yet. All future outgoing mail is archived automatically.'
                : 'No messages found in this folder.'}
            </div>
          )}
        </div>
      </div>

      {/* Reader & Reply Pane */}
      <div className="card flex flex-col overflow-hidden xl:col-span-5">
        {loadingDetail && (
          <div className="p-10 text-center text-xs text-slate-400">Loading message...</div>
        )}
        {!loadingDetail && !active && (
          <div className="flex flex-1 flex-col items-center justify-center p-10 text-center text-xs text-slate-500">
            <MailOpen className="mb-2 h-8 w-8 text-slate-600" />
            Select an email to read the full content, view attachments, or reply directly.
          </div>
        )}
        {!loadingDetail && active && (
          <div className="flex flex-1 flex-col">
            <div className="space-y-2 border-b border-slate-800 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h2 className="text-sm font-semibold text-white">{active.subject}</h2>
                <div className="flex items-center gap-1.5">
                  <button onClick={toggleUnread} className="btn-secondary px-2.5 py-1 text-[11px]">
                    {active.is_read ? 'Mark Unread' : 'Mark Read'}
                  </button>
                  <button onClick={startReply} className="btn-primary px-2.5 py-1 text-[11px]">
                    <Reply className="h-3.5 w-3.5" /> Reply
                  </button>
                </div>
              </div>
              <div className="space-y-0.5 text-[11px] text-slate-400">
                <div><strong>From:</strong> <span className="font-mono text-slate-200">{active.from}</span></div>
                <div><strong>To:</strong> <span className="font-mono text-slate-200">{active.to}</span></div>
                {active.cc && <div><strong>Cc:</strong> <span className="font-mono text-slate-300">{active.cc}</span></div>}
                <div><strong>Date:</strong> {new Date(active.date_iso).toLocaleString()}</div>
              </div>
              {active.attachments.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {active.attachments.map((att) => (
                    <a
                      key={att.index}
                      href={`/api/mail/attachment?mailbox=${encodeURIComponent(active.mailbox)}&folder=${encodeURIComponent(active.folder)}&filename=${encodeURIComponent(active.filename)}&index=${att.index}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                    >
                      <Paperclip className="h-3 w-3 text-indigo-300" />
                      {att.filename}
                      <span className="text-slate-400">({Math.max(1, Math.round(att.size / 1024))}K)</span>
                      <Download className="h-3 w-3 text-slate-400" />
                    </a>
                  ))}
                </div>
              )}
              {active.html_body && (
                <div className="pt-1">
                  <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b1120] p-0.5 text-[11px]">
                    <button
                      onClick={() => setViewMode('html')}
                      className={`rounded-md px-2.5 py-1 ${viewMode === 'html' ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
                    >
                      HTML
                    </button>
                    <button
                      onClick={() => setViewMode('text')}
                      className={`rounded-md px-2.5 py-1 ${viewMode === 'text' ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
                    >
                      Plain Text
                    </button>
                  </div>
                </div>
              )}
            </div>

            {replyOpen ? (
              <form onSubmit={sendReply} className="space-y-3 p-4">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">From Mailbox</label>
                    <select className="input py-1.5 font-mono text-xs" value={replyFrom} onChange={(e) => setReplyFrom(e.target.value)}>
                      {mailboxes.map((mb) => (
                        <option key={mb.email} value={mb.email}>{mb.email}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">To</label>
                    <input className="input py-1.5 font-mono text-xs" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} required />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Subject</label>
                  <input className="input py-1.5 text-xs" value={replySubject} onChange={(e) => setReplySubject(e.target.value)} required />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Message</label>
                  <textarea
                    className="input min-h-[220px] font-mono text-xs"
                    value={replyBody}
                    onChange={(e) => setReplyBody(e.target.value)}
                    required
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setReplyOpen(false)} className="btn-secondary py-1.5 text-xs">
                    Cancel
                  </button>
                  <button type="submit" disabled={sending} className="btn-primary py-1.5 text-xs">
                    <Send className="h-3.5 w-3.5" /> {sending ? 'Sending...' : 'Send Reply'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="max-h-[60vh] flex-1 overflow-auto p-4">
                {viewMode === 'html' && active.html_body ? (
                  <iframe
                    title="Email preview"
                    sandbox=""
                    srcDoc={active.html_body}
                    className="min-h-[420px] w-full rounded-xl border border-slate-800 bg-white"
                  />
                ) : (
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-200">
                    {active.text_body || '(Empty message body)'}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
