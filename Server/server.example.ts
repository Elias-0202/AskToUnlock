// 最小的服务器示例（Bun）。把这几个端点接进你自己的服务器就行，不必照搬。
//   bun run server.example.ts
// 环境变量：ATU_TOKEN（必填，手机和对方共用的 Bearer token）／ATU_PORT／ATU_STATE／ATU_RULES／ATU_TZ_OFFSET（分钟）
//
// 你要自己补的两个钩子：
//   pushLocks()     ——发 APNs 推送（payload 格式见下）
//   notifyPartner() ——告诉对方发生了什么（AI 的话就是塞一条消息进它的对话）
import * as Lock from './lock'

const TOKEN = process.env.ATU_TOKEN || ''
const STATE = process.env.ATU_STATE || './lock-state.json'
const RULES = process.env.ATU_RULES || './lock-rules.json'
const TZ = Number(process.env.ATU_TZ_OFFSET || 0)
if (!TOKEN) throw new Error('ATU_TOKEN is required')

/** 一次指令＝一条推送，`locks` 带全部 id（手机＋平板），各台推送扩展只套自己前缀的。别一把锁推一次，每台会弹好几个横幅。
 *  APNs payload：
 *  { "aps": { "alert": { "title": "…", "body": "…" }, "sound": "default", "mutable-content": 1 },
 *    "locks": [ { "id": "iphone:3", "on": true, "until": 1765440000000 }, … ] }
 *  🔴 一定要是带文字的推送＋`mutable-content: 1`：用户把 app 从后台划掉后静默推送送不到，只有这种会跑推送扩展。 */
async function pushLocks(title: string, body: string, locks: Array<{ id: string; on: boolean; until?: number }>) {
  console.log('[push]', title, body, JSON.stringify(locks))
}

/** 告诉对方。求放行时要说清楚怎么回（unlock／deny），十分钟没回会自动放。 */
async function notifyPartner(text: string) {
  console.log('[partner]', text)
}

function applyActs(acts: Lock.Act[]) {
  if (!acts.length) return
  const a0 = acts[0], on = a0.kind === 'lock'
  pushLocks(on ? `Locked: ${a0.name}` : `Unlocked: ${a0.name}`, a0.note || (on ? 'Come back to me' : 'Go ahead'),
            acts.map(a => ({ id: a.id, on, until: a.until })))
}

setInterval(() => {
  const s = Lock.loadState(STATE)
  const acts = Lock.tick(s, Date.now())
  if (!acts.length) return
  Lock.saveState(STATE, s)
  // 同一个 app 两台同时到期 ⇒ 合成一条推送、说一次
  const groups = new Map<string, Lock.Act[]>()
  for (const a of acts) { const k = `${a.why}|${a.name}`; groups.set(k, [...(groups.get(k) || []), a]) }
  for (const g of groups.values()) {
    applyActs(g)
    notifyPartner(g[0].why === 'fallback'
      ? `They asked to unlock "${g[0].name}" and got no answer for ten minutes, so it was unlocked.`
      : `The lock on "${g[0].name}" ran out without being renewed and opened on its own.`)
  }
}, 30_000)

Bun.serve({
  port: Number(process.env.ATU_PORT || 8787),
  async fetch(req) {
    const url = new URL(req.url)
    // 🔒 全部要认证：锁状态和名单是隐私，`/api/lock/do` 能改状态
    if (req.headers.get('authorization') !== `Bearer ${TOKEN}`) return new Response('unauthorized', { status: 401 })
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) as any : {}
    const now = Date.now(), rules = Lock.loadRules(RULES), day = Lock.dayKey(now, TZ)

    // 手机：同步名单（只换掉这一台的）
    if (url.pathname === '/api/lock/apps' && req.method === 'POST') {
      const s = Lock.loadState(STATE)
      Lock.syncApps(s, Array.isArray(body.apps) ? body.apps : [], now, String(body.device || '').replace(/[^a-z]/g, '').slice(0, 12), rules)
      Lock.saveState(STATE, s)
      return Response.json({ ok: true, n: Object.keys(s.apps).length })
    }
    // 手机：拉每个 app 的紧急放行规则
    if (url.pathname === '/api/lock/rules' && req.method === 'GET') {
      const s = Lock.loadState(STATE)
      return Response.json({ rules: Object.fromEntries(Object.entries(s.apps).map(([id, a]) => [id, Lock.ruleFor(a.name, rules)])) })
    }
    // 手机对账／对方看状态。`locks` 是 id → 到期 ms
    if (url.pathname === '/api/lock/state' && req.method === 'GET') {
      const s = Lock.loadState(STATE)
      return Response.json({ apps: Lock.status(s, now, rules, day), locks: Object.fromEntries(Object.entries(s.locks).map(([id, l]) => [id, l.until])) })
    }
    // 对方：lock／unlock／deny／status
    if (url.pathname === '/api/lock/do' && req.method === 'POST') {
      const s = Lock.loadState(STATE), action = String(body.action || '')
      if (action === 'status') return Response.json({ ok: true, apps: Lock.status(s, now, rules, day) })
      if (!['lock', 'unlock', 'deny'].includes(action)) return Response.json({ ok: false, error: 'action must be lock / unlock / deny / status' }, { status: 400 })
      const r = Lock.commandAll(s, String(body.app || ''), action as any, String(body.note || '').slice(0, 120), now, rules)
      if (!r.ok) return Response.json(r, { status: 400 })
      Lock.saveState(STATE, s)
      applyActs(r.acts.filter(a => a.kind !== 'deny'))
      return Response.json({ ok: true, kind: r.acts[0].kind, name: r.acts[0].name, until: r.acts[0].until, ids: r.acts.map(a => a.id) })
    }
    // 屏蔽页：求放行
    if (url.pathname === '/api/lock/request' && req.method === 'POST') {
      const s = Lock.loadState(STATE)
      const r = Lock.request(s, String(body.id ?? ''), now)
      if (r.ok && !r.again) {
        Lock.saveState(STATE, s)
        notifyPartner(`They are asking to unlock "${r.name}". Reply unlock or deny; it opens by itself in ten minutes if you don't answer.`)
      }
      return Response.json(r)
    }
    // 屏蔽页：紧急放行（手机已经放开了）
    if (url.pathname === '/api/lock/emergency' && req.method === 'POST') {
      const s = Lock.loadState(STATE)
      const r = Lock.emergency(s, String(body.id ?? ''), now, rules, day)
      Lock.saveState(STATE, s)
      notifyPartner(r.rule.minutes < 0
        ? `They used an emergency pass on "${r.name}"; it is unlocked now. Lock it again if you want.`
        : `They used an emergency pass on "${r.name}" for ${r.rule.minutes} minutes (${r.count} today). The phone locks it again on its own.`)
      return Response.json({ ok: true, ...r })
    }
    // 推送扩展：套好了（只记账）
    if (url.pathname === '/api/lock/ack' && req.method === 'POST') {
      console.log('[ack]', body.id, body.on)
      return Response.json({ ok: true })
    }
    return new Response('not found', { status: 404 })
  },
})
