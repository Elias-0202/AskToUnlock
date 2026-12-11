#!/usr/bin/env node
// AskToUnlock 的 MCP 服务器（stdio，零依赖）。给 AI 一个 `lock_app` 工具，转发到你自己的服务器 `POST /api/lock/do`。
//   ATU_BASE=https://your.server ATU_TOKEN=… node lock-mcp.mjs
// Node 18+ 或 Bun 都能跑。
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const BASE = (process.env.ATU_BASE || '').replace(/\/+$/, '')
const TOKEN = process.env.ATU_TOKEN || ''
const TOOL = JSON.parse(readFileSync(new URL('../lock_app.tool.json', import.meta.url), 'utf8'))

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

async function callLock(args) {
  if (!BASE || !TOKEN) return { text: 'ATU_BASE and ATU_TOKEN are not set for this MCP server.', isError: true }
  const action = String(args?.action || '')
  if (!['lock', 'unlock', 'deny', 'status'].includes(action)) return { text: 'action must be lock / unlock / deny / status', isError: true }
  if (action !== 'status' && !args?.app) return { text: 'app is required for lock / unlock / deny', isError: true }
  try {
    const r = await fetch(`${BASE}/api/lock/do`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ action, app: args.app, note: args.note }),
      signal: AbortSignal.timeout(15_000),
    })
    const body = await r.json().catch(() => ({}))
    if (!r.ok || body.ok === false) return { text: body.error || `server answered ${r.status}`, isError: true }
    return { text: summarize(action, body), isError: false }
  } catch (e) {
    return { text: `could not reach the lock server: ${e?.message || e}`, isError: true }
  }
}

// 回执写短：AI 每次都要读它
function summarize(action, b) {
  if (action === 'status') {
    const apps = b.apps || []
    if (!apps.length) return 'Their list is empty.'
    return apps.map(a => {
      const bits = [`${a.name} (${(a.devices || []).join('+')})`]
      if (a.locked) bits.push(`locked, ${a.locked.minutesLeft} min left`)
      if (a.requesting) bits.push(`asking to unlock, auto release in ${a.requesting.minutesToAutoRelease} min`)
      if (a.emergencyToday) bits.push(`${a.emergencyToday} emergency pass(es) today`)
      return bits.join(': ')
    }).join('\n')
  }
  if (b.kind === 'lock') return `Locked "${b.name}" until ${new Date(b.until).toISOString()}.`
  if (b.kind === 'unlock') return `Unlocked "${b.name}".`
  return `Kept "${b.name}" locked; the ten-minute auto release is cancelled.`
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  const { id, method, params } = msg
  if (id === undefined) return                                  // notifications（initialized 等）不用回
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'asktounlock', version: '1.0.0' },
    })
  }
  if (method === 'ping') return reply(id, {})
  if (method === 'tools/list') return reply(id, { tools: [TOOL] })
  if (method === 'tools/call') {
    if (params?.name !== TOOL.name) return fail(id, -32602, `unknown tool ${params?.name}`)
    const r = await callLock(params.arguments || {})
    return reply(id, { content: [{ type: 'text', text: r.text }], isError: r.isError })
  }
  fail(id, -32601, `method not found: ${method}`)
})
