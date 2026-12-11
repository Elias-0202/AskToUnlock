# 让 AI 来锁

服务器那半不在乎上锁的是人还是 AI，它只认 `POST /api/lock/do`。要让 AI 来锁，需要接两条线：

1. **AI → 服务器**：给 AI 一个工具，调用时转发成 `POST /api/lock/do`。

   **现成的 MCP 服务器**：[`mcp/lock-mcp.mjs`](mcp/lock-mcp.mjs)，零依赖，Node 18+ 或 Bun。它跑在你自己的电脑上、连你自己的服务器。以 Claude Code 为例，在 `.mcp.json` 里加：

   ```json
   {
     "mcpServers": {
       "asktounlock": {
         "command": "node",
         "args": ["/path/to/AskToUnlock/AI/mcp/lock-mcp.mjs"],
         "env": { "ATU_BASE": "https://your.server", "ATU_TOKEN": "…" }
       }
     }
   }
   ```

   Claude Desktop 等其他 MCP 客户端同理。不用 MCP 的话，照 [`lock_app.tool.json`](lock_app.tool.json) 自己接 function calling，参数原样转发：

   ```
   POST /api/lock/do
   Authorization: Bearer <token>
   {"action": "lock", "app": "YouTube", "note": "Come talk to me"}
   ```

   回传 `{ok, kind, name, until, ids}`，失败时 `{ok: false, error}`，`error` 里会列出名单上有哪些 app，AI 看了能自己改正。`status` 回每个 app 一行（手机和平板合并）。

2. **服务器 → AI**：`server.example.ts` 里的 `notifyPartner(text)`。用户求放行、紧急放行、自动放行、锁到期时都会调它。你要把这句话送进 AI 的对话里，让它**醒过来**看到，例如：
   - 常驻的 agent：作为一条新的用户消息／系统事件注入。
   - 聊天型的：存进待读队列，下一次对话开头带上。但这样「求放行」可能等不到它回，十分钟后就自动放行了。

## 我们实际用下来的几条

- **每次上锁都带一句话。** 这句话会变成推送出现在锁屏上，也是用户点开被锁的 app 之前看到的第一句。没有这句话，锁就只是一道冷冰冰的门。
- **求放行的消息里直接告诉 AI 怎么回。** 例如「They are asking to unlock X. Reply unlock or deny.」AI 不需要记住规则，看到消息就知道下一步。
- **没做定时锁、按用量锁。** 那样它就成了一个闹钟。随手锁、凭判断锁，才像一个人在看着你。
- **两小时自己解开、十分钟没回自动放行，这两条不要拿掉。** AI 会换会话、会忘、会卡住；这两条保证用户不会被一个没人记得的锁关住。
- **紧急放行不经过 AI。** 次数和时长写在规则表里，用户自己掌握。用完了 AI 会被告知，要不要再锁由它决定。
- **给 AI 看的通知用系统的口吻发**，不要伪装成用户本人说的话。

## 更省的做法：动作标签

**工具调用要两次生成**：AI 先生成一次「调用 lock_app」，拿到结果后再生成一次来收尾。每一次都要把整段对话重新读一遍，对话越长越贵。

如果你的 AI 回复本来就会经过你的程序（转发到聊天界面、推送之类），可以不给它工具，让它在回复里直接写标签，由程序在回复送出时替它调用：

```
[lock:YouTube|Come talk to me]
[unlock:YouTube]
[deny:YouTube]
```

这样「回一句话＋上锁」只需要**一次**生成。代价是 AI 当下看不到结果（例如名字写错了），可以由程序在下一轮把结果补给它。

我们自己就是这样用的：平常上锁、放行写标签，要看名单和状态时才调工具。
