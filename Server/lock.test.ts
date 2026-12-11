// bun test
import { test, expect } from 'bun:test'
import * as L from './lock'

const H = 3600_000, M = 60_000
const rules: L.Rules = {
  default: { times: -1, minutes: -1 },
  rules: [
    { names: ['Social', 'YouTube'], times: 1, minutes: 15 },
    { names: ['Game'], times: 1, minutes: 30 },
  ],
  aliases: [['YouTube', 'YT']],
}
const day = '2030-01-01'
const fresh = () => structuredClone({ apps: {}, locks: {}, requests: {}, emergency: {} }) as L.LockState

test('lock by name, renew, expire', () => {
  const s = fresh(), now = 1_900_000_000_000
  L.syncApps(s, [{ id: 'iphone:0', name: 'Social' }], now, 'iphone', rules)
  const r = L.commandAll(s, 'social', 'lock', 'hey', now, rules)
  expect(r.ok && r.acts[0].until).toBe(now + 2 * H)
  L.commandAll(s, 'Social', 'lock', '', now + H, rules)
  expect(s.locks['iphone:0'].until).toBe(now + 3 * H)
  const acts = L.tick(s, now + 3 * H + 1)
  expect(acts.map(a => a.why)).toEqual(['expire'])
  expect(s.locks['iphone:0']).toBeUndefined()
})

test('unknown app lists what is on the list', () => {
  const s = fresh()
  L.syncApps(s, [{ id: 'iphone:0', name: 'Social' }], 0, 'iphone', rules)
  const r = L.commandAll(s, 'Nope', 'lock', '', 0, rules)
  expect(r.ok).toBe(false)
  expect(!r.ok && r.error).toContain('Social')
})

test('ask to unlock: ten minutes without answer opens it; deny keeps it; second tap does not re-notify', () => {
  const s = fresh(), now = 0
  L.syncApps(s, [{ id: 'iphone:0', name: 'Social' }, { id: 'iphone:1', name: 'Game' }], now, 'iphone', rules)
  L.commandAll(s, 'Social', 'lock', '', now, rules)
  const q1 = L.request(s, 'iphone:0', now), q2 = L.request(s, 'iphone:0', now + 5000)
  expect(q1.ok && !q1.again).toBe(true)
  expect(q2.again).toBe(true)
  expect(L.tick(s, now + 10 * M + 1).map(a => a.why)).toEqual(['fallback'])
  L.commandAll(s, 'Game', 'lock', '', now, rules)
  L.request(s, 'iphone:1', now)
  L.commandAll(s, 'Game', 'deny', '', now + M, rules)
  expect(L.tick(s, now + 11 * M)).toEqual([])
  expect(s.locks['iphone:1']).toBeDefined()
  expect(L.request(fresh(), 'x', 0).ok).toBe(false)
})

test('emergency: counts per day; minutes<0 removes the server lock', () => {
  const s = fresh(), now = 0
  L.syncApps(s, [{ id: 'iphone:0', name: 'Game' }, { id: 'iphone:1', name: 'Notes' }], now, 'iphone', rules)
  L.commandAll(s, 'Game', 'lock', '', now, rules)
  expect(L.emergency(s, 'iphone:0', now, rules, day).count).toBe(1)
  expect(L.emergency(s, 'iphone:0', now, rules, day).count).toBe(2)
  expect(s.locks['iphone:0']).toBeDefined()                  // 计时型：锁还在，到点手机自己盖回去
  L.commandAll(s, 'Notes', 'lock', '', now, rules)
  L.emergency(s, 'iphone:1', now, rules, day)                // default -1/-1
  expect(s.locks['iphone:1']).toBeUndefined()
})

test('two devices sync separately; a name locks both; removing from one keeps the other', () => {
  const s = fresh(), now = 0
  L.syncApps(s, [{ id: 'iphone:0', name: 'Social' }, { id: 'iphone:1', name: 'Mail' }], now, 'iphone', rules)
  L.syncApps(s, [{ id: 'ipad:0', name: 'Social' }], now, 'ipad', rules)
  expect(Object.keys(s.apps).length).toBe(3)
  const r = L.commandAll(s, 'Social', 'lock', '', now, rules)
  expect(r.ok && r.acts.length).toBe(2)
  L.syncApps(s, [{ id: 'iphone:1', name: 'Mail' }], now, 'iphone', rules)
  expect(s.locks['iphone:0']).toBeUndefined()
  expect(s.locks['ipad:0']).toBeDefined()
})

test('aliases, containment, and newly added apps inherit an existing lock', () => {
  const s = fresh(), now = 0
  L.syncApps(s, [{ id: 'iphone:0', name: 'YT' }, { id: 'iphone:1', name: 'Game' }], now, 'iphone', rules)
  expect(L.resolveAll(s, 'YouTube', rules)).toEqual(['iphone:0'])
  expect(L.ruleFor('YT', rules)).toEqual({ times: 1, minutes: 15 })
  expect(L.resolveAll(s, 'Game Ultimate Edition', rules)).toEqual(['iphone:1'])
  expect(L.resolveAll(s, 'Unrelated', rules)).toEqual([])
  L.commandAll(s, 'YT', 'lock', '', now, rules)
  L.syncApps(s, [{ id: 'iphone:0', name: 'YT' }, { id: 'iphone:1', name: 'Game' }, { id: 'iphone:2', name: 'YouTube' }], now + M, 'iphone', rules)
  expect(s.locks['iphone:2']?.until).toBe(s.locks['iphone:0'].until)
  expect(s.locks['iphone:1']).toBeUndefined()
})

test('status merges the same app across devices and aliases', () => {
  const s = fresh(), now = 0
  L.syncApps(s, [{ id: 'iphone:0', name: 'YouTube' }], now, 'iphone', rules)
  L.syncApps(s, [{ id: 'ipad:0', name: 'YT' }, { id: 'ipad:1', name: 'Game' }], now, 'ipad', rules)
  L.commandAll(s, 'YouTube', 'lock', '', now, rules)
  const st = L.status(s, now, rules, day)
  expect(st.length).toBe(2)
  expect(st.find(a => a.name.includes('YouTube'))?.locked?.minutesLeft).toBe(120)
})
