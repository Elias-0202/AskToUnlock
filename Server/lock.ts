// AskToUnlock 服务器端的状态逻辑。只管「状态」：谁锁着、谁在求放行、今天紧急放行了几次。
// 推送、通知对方、写日志这些副作用都不在这里：函数回传「该做什么」，由调用方去做，方便测试。
//
// 规则：
//   ・只有对方（伴侣或 AI）上锁；名单里的 app 都能锁，锁不锁由对方判断。
//   ・每把锁 LOCK_TTL_MS（默认 2 小时）没人续就自己解开。对方忘了、或换了会话不知道还挂着一把，也不会一直锁下去。
//   ・用户按「求放行」，REQ_FALLBACK_MS（默认 10 分钟）没人回就自动放行。不能把人关在没人开门的房间里。
//   ・紧急放行不问对方，次数和分钟看规则表；手机那头自己判断、自己放开，这里只记账。
import { readFileSync, writeFileSync, renameSync } from 'fs'

export const LOCK_TTL_MS = 2 * 3600_000
export const REQ_FALLBACK_MS = 10 * 60_000

export type LockState = {
  apps: Record<string, { name: string; at: number }>               // id（`iphone:3`）→ 用户起的名字
  locks: Record<string, { until: number; note: string; at: number }>
  requests: Record<string, { at: number; deadline: number }>
  emergency: Record<string, Record<string, number>>               // 日期 → id → 次数（只留今天）
  emopen?: Record<string, number>                                 // id → 计时型紧急放行到期（ms）
}
export type Rule = { times: number; minutes: number }               // times<0 不限次数；minutes<0 放行＝解锁，不计时
export type Rules = { default: Rule; rules: Array<{ names: string[]; times: number; minutes: number }>; aliases?: string[][] }
export type Act = { kind: 'lock' | 'unlock' | 'deny'; id: string; name: string; until?: number; note: string; why?: 'fallback' | 'expire' }

const EMPTY: LockState = { apps: {}, locks: {}, requests: {}, emergency: {} }

// ── 存取 ──

export function loadState(file: string): LockState {
  try { return { ...structuredClone(EMPTY), ...JSON.parse(readFileSync(file, 'utf-8')) } } catch { return structuredClone(EMPTY) }
}
export function saveState(file: string, s: LockState) {
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(s, null, 1))
  renameSync(tmp, file)                                            // 原子换名，写到一半断电也不会留下半个文件
}
export function loadRules(file: string): Rules {
  try { return JSON.parse(readFileSync(file, 'utf-8')) } catch { return { default: { times: 3, minutes: 30 }, rules: [] } }
}

// ── 名字比对 ──

/** 名字归一：去空白、不分大小写、NFKC。中文简繁混用的话，换成你自己的（例如 OpenCC 繁→简）：
 *  `setNormalizer(s => t2s(defaultNormalize(s)))`。🔑 往简体归一：繁→简一对一，简→繁会碰到异体字。 */
export const defaultNormalize = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()
let normalize = defaultNormalize
export function setNormalizer(fn: (s: string) => string) { normalize = fn }

/** 名字连同别名组（规则表的 `aliases`，例如 ["YouTube","YT"]），都已归一。 */
function aliasGroup(name: string, rules: Rules): Set<string> {
  const n = normalize(name), group = new Set([n])
  for (const g of rules.aliases || []) if (g.some(x => normalize(x) === n)) for (const x of g) group.add(normalize(x))
  return group
}

export function ruleFor(name: string, rules: Rules): Rule {
  const group = aliasGroup(name, rules)
  for (const r of rules.rules) if (r.names.some(x => group.has(normalize(x)))) return { times: r.times, minutes: r.minutes }
  return rules.default
}

/** 对方说的可能是名字也可能是 id。名字回**所有**同名的（手机和平板各有一个同名 app ⇒ 一起锁）。
 *  完全对不上时退一步比「谁包含谁」：对方从屏幕时间看到的是系统名（「金铲铲之战」），名单里是用户起的（「金铲铲」）。 */
export function resolveAll(s: LockState, target: string, rules: Rules): string[] {
  if (s.apps[target]) return [target]
  const n = normalize(target)
  const group = aliasGroup(target, rules)
  const exact = Object.entries(s.apps).filter(([, a]) => group.has(normalize(a.name))).map(([id]) => id)
  if (exact.length || !n) return exact
  return Object.entries(s.apps).filter(([, a]) => { const m = normalize(a.name); return m.length >= 1 && (n.includes(m) || m.includes(n)) }).map(([id]) => id)
}

// ── 名单 ──

/** 一台设备同步它自己的名单。🔴 只换掉那一台的，不碰别台的：整包覆盖的话后到的那台会把先到的抹掉。 */
export function syncApps(s: LockState, list: Array<{ id: string | number; name: string }>, now: number, device: string, rules: Rules) {
  const next: LockState['apps'] = {}
  for (const [id, a] of Object.entries(s.apps)) if (id.includes(':') && !id.startsWith(device + ':')) next[id] = a
  for (const a of list) {
    const id = String(a.id), name = String(a.name || '').trim()
    if (id && name) next[id] = { name, at: now }
  }
  // 新加进名单的 app，如果同名（含别名）的已经锁着 ⇒ 跟着锁到同一个时刻
  const keyOf = (name: string) => [...aliasGroup(name, rules)].sort()[0]
  for (const [id, a] of Object.entries(next)) {
    if (s.apps[id] || s.locks[id]) continue
    const src = Object.keys(s.locks).find(l => next[l] && keyOf(next[l].name) === keyOf(a.name) && s.locks[l].until > now)
    if (src) s.locks[id] = { ...s.locks[src], at: now }
  }
  s.apps = next
  // 从名单拿掉的 app，锁和求放行一起清
  for (const id of Object.keys(s.locks)) if (!next[id]) delete s.locks[id]
  for (const id of Object.keys(s.requests)) if (!next[id]) delete s.requests[id]
}

// ── 对方的指令 ──

/** lock ＝ 锁（已锁着就是续 TTL）／unlock ＝ 放行／deny ＝ 不放（保持锁、取消十分钟自动放行）。 */
export function commandAll(s: LockState, target: string, action: 'lock' | 'unlock' | 'deny', note: string, now: number, rules: Rules):
  { ok: true; acts: Act[] } | { ok: false; error: string } {
  const ids = resolveAll(s, target, rules)
  if (!ids.length) return { ok: false, error: `No app named "${target}". On the list: ${[...new Set(Object.values(s.apps).map(a => a.name))].join(', ') || '(empty)'}` }
  const acts: Act[] = []; let lastErr = ''
  for (const id of ids) {
    const name = s.apps[id].name
    if (action === 'lock') {
      s.locks[id] = { until: now + LOCK_TTL_MS, note, at: now }
      delete s.requests[id]
      acts.push({ kind: 'lock', id, name, until: s.locks[id].until, note })
    } else if (action === 'unlock') {
      delete s.locks[id]; delete s.requests[id]
      acts.push({ kind: 'unlock', id, name, note })
    } else if (s.locks[id]) {
      delete s.requests[id]
      acts.push({ kind: 'deny', id, name, note })
    } else lastErr = `"${name}" is not locked`
  }
  return acts.length ? { ok: true, acts } : { ok: false, error: lastErr }
}

// ── 用户在屏蔽页上按的 ──

/** 「求放行」。没锁着的不记。十分钟内重复按回 `again`：不重设十分钟、不再叫对方一次。 */
export function request(s: LockState, id: string, now: number): { ok: boolean; name?: string; why?: string; again?: boolean } {
  if (!s.apps[id]) return { ok: false, why: 'unknown app' }
  if (!s.locks[id]) return { ok: false, name: s.apps[id].name, why: 'not locked' }
  if (s.requests[id] && now < s.requests[id].deadline) return { ok: true, name: s.apps[id].name, again: true }
  s.requests[id] = { at: now, deadline: now + REQ_FALLBACK_MS }
  return { ok: true, name: s.apps[id].name }
}

/** 「紧急放行」（手机已经自己放开了），这里只记账。 */
export function emergency(s: LockState, id: string, now: number, rules: Rules, day: string): { name: string; count: number; rule: Rule } {
  const name = s.apps[id]?.name || id
  s.emergency = { [day]: s.emergency[day] || {} }
  s.emergency[day][id] = (s.emergency[day][id] || 0) + 1
  delete s.requests[id]
  const rule = ruleFor(name, rules)
  // minutes<0 ＝ 这一下就是解锁：服务器的锁也拿掉，不然手机回前台对账时会被盖回去
  if (rule.minutes < 0) delete s.locks[id]
  else { s.emopen = Object.fromEntries(Object.entries(s.emopen || {}).filter(([, t]) => t > now)); s.emopen[id] = now + rule.minutes * 60_000 }
  return { name, count: s.emergency[day][id], rule }
}

// ── 定时 ──

/** 每 30 秒跑一次：求放行到时没人回 → 自动放；锁到期 → 自己解。回传要放行的清单（推送由调用方做）。 */
export function tick(s: LockState, now: number): Act[] {
  const out: Act[] = []
  for (const [id, r] of Object.entries(s.requests)) {
    if (now < r.deadline) continue
    delete s.requests[id]
    if (!s.locks[id]) continue
    delete s.locks[id]
    out.push({ kind: 'unlock', id, name: s.apps[id]?.name || id, note: 'No answer, so you are free to go', why: 'fallback' })
  }
  for (const [id, l] of Object.entries(s.locks)) {
    if (now < l.until) continue
    delete s.locks[id]; delete s.requests[id]
    out.push({ kind: 'unlock', id, name: s.apps[id]?.name || id, note: 'The lock ran out on its own', why: 'expire' })
  }
  return out
}

// ── 给对方看的 ──

/** 同一个 app 合成一行（手机和平板各一份、别名，都算同一个）。 */
export function status(s: LockState, now: number, rules: Rules, day: string) {
  const groups = new Map<string, { names: string[]; ids: string[] }>()
  for (const [id, a] of Object.entries(s.apps)) {
    const key = [...aliasGroup(a.name, rules)].sort()[0]
    const g = groups.get(key) || { names: [], ids: [] }
    if (!g.names.includes(a.name)) g.names.push(a.name)
    g.ids.push(id); groups.set(key, g)
  }
  const devName = (id: string) => id.startsWith('ipad:') ? 'iPad' : id.startsWith('iphone:') ? 'iPhone' : '?'
  return [...groups.values()].map(({ names, ids }) => {
    const locked = ids.filter(id => s.locks[id]), req = ids.filter(id => s.requests[id])
    return {
      name: names.join(' / '), devices: [...new Set(ids.map(devName))], ids,
      locked: locked.length ? { minutesLeft: Math.max(...locked.map(id => Math.max(0, Math.round((s.locks[id].until - now) / 60000)))), note: s.locks[locked[0]].note } : null,
      requesting: req.length ? { minutesToAutoRelease: Math.max(...req.map(id => Math.max(0, Math.round((s.requests[id].deadline - now) / 60000)))) } : null,
      emergencyToday: Math.max(0, ...ids.map(id => s.emergency[day]?.[id] || 0)),
      rule: ruleFor(names[0], rules),
    }
  })
}

/** 「今天」的日期字符串（按 `tzOffsetMinutes` 算，例如 UTC+8 传 480）。 */
export function dayKey(now: number, tzOffsetMinutes = 0) {
  return new Date(now + tzOffsetMinutes * 60_000).toISOString().slice(0, 10)
}
