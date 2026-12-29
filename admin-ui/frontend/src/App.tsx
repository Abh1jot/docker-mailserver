import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Bell,
  Forward,
  Gauge,
  Globe,
  Inbox,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Mail,
  Menu,
  RefreshCw,
  ScrollText,
  Send,
  Shield,
  Sparkles,
  Star,
  Users,
  X,
} from 'lucide-react'
import {
  api,
  type AccountItem,
  type AlertsSummary,
  type AliasItem,
  type DeliverabilityData,
  type DnsData,
  type Fail2banData,
  type OverviewData,
  type QueueItem,
} from './api'
import { AccountsTab } from './components/AccountsTab'
import { AliasesTab } from './components/AliasesTab'
import { DeliverabilityTab } from './components/DeliverabilityTab'
import { DnsTab } from './components/DnsTab'
import { InboxTab } from './components/InboxTab'
import { LoginView } from './components/LoginView'
import { LogsTab } from './components/LogsTab'
import { OverviewTab } from './components/OverviewTab'
import { QueueTab } from './components/QueueTab'
import { RateLimitsTab } from './components/RateLimitsTab'
import { SecurityTab } from './components/SecurityTab'
import { SentLogsTab } from './components/SentLogsTab'
import { SupportTab } from './components/SupportTab'

const NAV = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'inbox', label: 'Read & Reply Mail', icon: Inbox },
  { id: 'support', label: 'Support & Alerts', icon: Star },
  { id: 'sent', label: 'Sent Mail Logs', icon: Send },
  { id: 'queue', label: 'Mail Queue', icon: ListTodo },
  { id: 'deliverability', label: 'Spam Check', icon: Sparkles },
  { id: 'limits', label: 'Rate Limits', icon: Gauge },
  { id: 'accounts', label: 'Mailboxes', icon: Users },
  { id: 'aliases', label: 'Aliases', icon: Forward },
  { id: 'dns', label: 'DNS & DKIM', icon: Globe },
  { id: 'security', label: 'Security', icon: Shield },
  { id: 'logs', label: 'Raw Logs', icon: ScrollText },
] as const

export default function App() {
  const [authChecked, setAuthChecked] = useState(false)
  const [user, setUser] = useState<string | null>(null)
  const [tab, setTab] = useState<string>('overview')
  const [inboxTarget, setInboxTarget] = useState<string | undefined>(undefined)
  const [mobileMenu, setMobileMenu] = useState(false)
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null)

  const [overview, setOverview] = useState<OverviewData | null>(null)
  const [accounts, setAccounts] = useState<AccountItem[]>([])
  const [aliases, setAliases] = useState<AliasItem[]>([])
  const [dnsData, setDnsData] = useState<DnsData | null>(null)
  const [dnsLoading, setDnsLoading] = useState(false)
  const [delivData, setDelivData] = useState<DeliverabilityData | null>(null)
  const [f2bData, setF2bData] = useState<Fail2banData | null>(null)
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [alerts, setAlerts] = useState<AlertsSummary | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const lastUnreadRef = useRef<number>(0)

  const notify = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ msg, kind })
    setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 4000)
  }, [])

  const loadCore = useCallback(async () => {
    setRefreshing(true)
    try {
      const [ov, ac, al, q, f2b] = await Promise.all([
        api<OverviewData>('/api/overview'),
        api<{ accounts: AccountItem[] }>('/api/accounts'),
        api<{ aliases: AliasItem[] }>('/api/aliases'),
        api<{ items: QueueItem[] }>('/api/queue'),
        api<Fail2banData>('/api/fail2ban'),
      ])
      setOverview(ov)
      setAccounts(ac.accounts)
      setAliases(al.aliases)
      setQueue(q.items)
      setF2bData(f2b)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to refresh data', 'err')
    } finally {
      setRefreshing(false)
    }
  }, [notify])

  const loadDns = useCallback(async () => {
    setDnsLoading(true)
    try {
      const d = await api<DnsData>('/api/dns')
      setDnsData(d)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'DNS check failed', 'err')
    } finally {
      setDnsLoading(false)
    }
  }, [notify])

  useEffect(() => {
    const onUnauth = () => setUser(null)
    window.addEventListener('dms-unauthorized', onUnauth)
    api<{ authenticated: boolean; username?: string }>('/api/auth/me')
      .then((res) => setUser(res.authenticated ? res.username || 'admin' : null))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true))
    return () => window.removeEventListener('dms-unauthorized', onUnauth)
  }, [])

  useEffect(() => {
    if (!user) return
    loadCore()
  }, [user, loadCore])

  // Real-time support notification polling every 10s
  useEffect(() => {
    if (!user) return
    const poll = () => {
      api<AlertsSummary>('/api/support/alerts')
        .then((res) => {
          setAlerts(res)
          if (res.unread_count > lastUnreadRef.current && res.recent_unread[0]) {
            const latest = res.recent_unread[0]
            notify(`New support mail on ${latest.mailbox}: ${latest.subject}`)
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              new Notification(`Support Mail → ${latest.mailbox}`, {
                body: `${latest.from_addr}\n${latest.subject}`,
              })
            }
          }
          lastUnreadRef.current = res.unread_count
        })
        .catch(() => {})
    }
    poll()
    const id = setInterval(poll, 10000)
    return () => clearInterval(id)
  }, [user, notify])

  useEffect(() => {
    if (user && tab === 'dns' && !dnsData) {
      loadDns()
    }
  }, [user, tab, dnsData, loadDns])

  async function logout() {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {})
    setUser(null)
  }

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090d16] text-sm text-slate-400">
        Loading AzionCloud Mail Admin...
      </div>
    )
  }

  if (!user) {
    return <LoginView onSuccess={(u) => setUser(u)} />
  }

  const currentNav = NAV.find((n) => n.id === tab) || NAV[0]

  return (
    <div className="flex min-h-screen bg-[#090d16]">
      {mobileMenu && (
        <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setMobileMenu(false)} />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-800/80 bg-[#0b1120] transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileMenu ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600/20 text-indigo-400 ring-1 ring-indigo-500/30">
              <Mail className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-white">AzionCloud Mail</div>
              <div className="text-[11px] text-slate-500">Admin Console</div>
            </div>
          </div>
          <button onClick={() => setMobileMenu(false)} className="rounded-lg p-1 text-slate-400 lg:hidden">
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-3">
          {NAV.map((item) => {
            const Icon = item.icon
            const active = tab === item.id
            const badge =
              item.id === 'inbox' && alerts && alerts.unread_count > 0
                ? alerts.unread_count
                : item.id === 'support' && alerts && (alerts.pending_notifications + alerts.failed_notifications) > 0
                  ? alerts.pending_notifications + alerts.failed_notifications
                  : 0
            return (
              <button
                key={item.id}
                onClick={() => {
                  setTab(item.id)
                  setMobileMenu(false)
                }}
                className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-indigo-600/15 text-indigo-300 ring-1 ring-inset ring-indigo-500/25'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </span>
                {badge > 0 && (
                  <span className="rounded-full bg-rose-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-300">
                    {badge}
                  </span>
                )}
              </button>
            )
          })}
        </nav>

        <div className="border-t border-slate-800/80 p-4">
          <div className="mb-3 flex items-center justify-between text-xs">
            <span className="text-slate-400">Signed in as</span>
            <span className="font-mono text-slate-200">{user}</span>
          </div>
          <button onClick={logout} className="btn-secondary w-full py-2 text-xs">
            <LogOut className="h-3.5 w-3.5" /> Sign Out
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-800/80 bg-[#090d16]/85 px-5 py-4 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <button onClick={() => setMobileMenu(true)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 lg:hidden">
              <Menu className="h-5 w-5" />
            </button>
            <div>
              <h1 className="text-base font-semibold text-white">{currentNav.label}</h1>
              <p className="text-xs text-slate-500">{overview?.hostname || 'mail.azioncloud.com'}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setTab('support')}
              className="btn-secondary relative px-2.5 py-1.5 text-xs"
              title="Support Mailboxes & Alerts"
            >
              <Bell className={`h-3.5 w-3.5 ${alerts && alerts.unread_count > 0 ? 'text-amber-400' : 'text-slate-400'}`} />
              {alerts && alerts.unread_count > 0 && (
                <span className="rounded-full bg-rose-500 px-1.5 py-0.2 font-mono text-[10px] font-bold text-white">
                  {alerts.unread_count}
                </span>
              )}
            </button>
            {overview && (
              <span className={overview.container.health === 'healthy' ? 'badge-ok hidden sm:inline-flex' : 'badge-warn hidden sm:inline-flex'}>
                <span className="h-1.5 w-1.5 rounded-full bg-current" />
                {overview.container.health}
              </span>
            )}
            <button onClick={() => (tab === 'dns' ? loadDns() : loadCore())} disabled={refreshing} className="btn-secondary py-1.5 text-xs">
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-5 sm:p-6">
          {tab === 'overview' && overview && <OverviewTab data={overview} onNavigate={setTab} />}
          {tab === 'inbox' && <InboxTab notify={notify} initialMailbox={inboxTarget} />}
          {tab === 'support' && (
            <SupportTab
              notify={notify}
              onOpenMailbox={(email) => {
                setInboxTarget(email)
                setTab('inbox')
              }}
            />
          )}
          {tab === 'sent' && <SentLogsTab notify={notify} />}
          {tab === 'queue' && <QueueTab items={queue} onReload={loadCore} notify={notify} />}
          {tab === 'deliverability' && <DeliverabilityTab data={delivData} onData={setDelivData} notify={notify} />}
          {tab === 'limits' && <RateLimitsTab notify={notify} />}
          {tab === 'accounts' && <AccountsTab accounts={accounts} onReload={loadCore} notify={notify} />}
          {tab === 'aliases' && <AliasesTab aliases={aliases} onReload={loadCore} notify={notify} />}
          {tab === 'dns' && <DnsTab data={dnsData} loading={dnsLoading} onReload={loadDns} notify={notify} />}
          {tab === 'security' && <SecurityTab data={f2bData} onReload={loadCore} notify={notify} />}
          {tab === 'logs' && <LogsTab />}
        </main>
      </div>

      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 rounded-xl border px-4 py-3 text-xs font-medium shadow-xl backdrop-blur-md ${
            toast.kind === 'err'
              ? 'border-rose-500/40 bg-rose-950/90 text-rose-200'
              : 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  )
}
