import { useState, type FormEvent } from 'react'
import { Ban, ShieldAlert, ShieldCheck, Unlock } from 'lucide-react'
import { api, type Fail2banData } from '../api'

export function SecurityTab({
  data,
  onReload,
  notify,
}: {
  data: Fail2banData | null
  onReload: () => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}) {
  const [ip, setIp] = useState('')
  const [jail, setJail] = useState('custom')
  const [busy, setBusy] = useState(false)

  async function banIp(targetIp: string, targetJail = 'custom') {
    setBusy(true)
    try {
      await api('/api/fail2ban/ban', {
        method: 'POST',
        body: JSON.stringify({ jail: targetJail, ip: targetIp }),
      })
      notify(`Banned ${targetIp} in ${targetJail}`)
      setIp('')
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Ban failed', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function unbanIp(targetIp: string, targetJail: string) {
    try {
      await api('/api/fail2ban/unban', {
        method: 'POST',
        body: JSON.stringify({ jail: targetJail, ip: targetIp }),
      })
      notify(`Unbanned ${targetIp}`)
      onReload()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unban failed', 'err')
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    await banIp(ip.trim(), jail)
  }

  if (!data) return null

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium text-white">
          <Ban className="h-4 w-4 text-rose-400" /> Manual IP Ban
        </div>
        <form onSubmit={handleSubmit} className="flex flex-wrap gap-3">
          <input
            className="input max-w-xs font-mono text-xs"
            placeholder="e.g. 203.0.113.42"
            value={ip}
            onChange={(e) => setIp(e.target.value)}
            required
          />
          <select className="input max-w-[160px]" value={jail} onChange={(e) => setJail(e.target.value)}>
            <option value="custom">custom (180d)</option>
            <option value="postfix">postfix</option>
            <option value="dovecot">dovecot</option>
          </select>
          <button type="submit" disabled={busy} className="btn-danger">
            <Ban className="h-4 w-4" /> Ban IP
          </button>
        </form>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {data.jails.map((j) => (
          <div key={j.name} className="card space-y-3 p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                <h3 className="font-mono text-sm font-semibold text-white">{j.name}</h3>
              </div>
              <span className={j.currently_banned > 0 ? 'badge-err' : 'badge-ok'}>
                {j.currently_banned} banned
              </span>
            </div>
            <div className="flex gap-4 text-xs text-slate-400">
              <span>Failed: <strong className="text-slate-200">{j.total_failed}</strong></span>
              <span>Total Bans: <strong className="text-slate-200">{j.total_banned}</strong></span>
            </div>

            <div>
              <div className="mb-1.5 text-[11px] uppercase tracking-wider text-slate-500">Banned IPs</div>
              {j.banned_ips.length === 0 ? (
                <p className="text-xs text-slate-500">No active bans in this jail.</p>
              ) : (
                <div className="space-y-1.5">
                  {j.banned_ips.map((b) => (
                    <div key={b} className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0b1120] px-2.5 py-1.5">
                      <span className="font-mono text-xs text-rose-300">{b}</span>
                      <button onClick={() => unbanIp(b, j.name)} className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white">
                        <Unlock className="h-3 w-3" /> Unban
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {j.ignore_ips.length > 0 && (
              <div>
                <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">Whitelisted</div>
                <div className="flex flex-wrap gap-1">
                  {j.ignore_ips.map((w) => (
                    <span key={w} className="badge-muted font-mono text-[10px]">{w}</span>
                  ))}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="card p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <ShieldAlert className="h-4 w-4 text-amber-400" /> Top Failed SASL Logins Today ({data.auth_failed_today})
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs uppercase tracking-wider text-slate-400">
              <tr>
                <th className="py-2.5 pr-4">Source IP</th>
                <th className="py-2.5 pr-4">Attempts</th>
                <th className="py-2.5 pr-4">Targeted Usernames</th>
                <th className="py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {data.top_offenders.map((o) => (
                <tr key={o.ip}>
                  <td className="py-2.5 pr-4 font-mono text-xs text-white">{o.ip}</td>
                  <td className="py-2.5 pr-4"><span className="badge-err font-mono">{o.attempts}</span></td>
                  <td className="py-2.5 pr-4 font-mono text-xs text-slate-400">{o.usernames.join(', ')}</td>
                  <td className="py-2.5 text-right">
                    <button onClick={() => banIp(o.ip, 'custom')} disabled={busy} className="btn-danger px-2.5 py-1 text-xs">
                      Ban
                    </button>
                  </td>
                </tr>
              ))}
              {data.top_offenders.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-xs text-slate-500">
                    No failed SASL login attempts recorded today.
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
