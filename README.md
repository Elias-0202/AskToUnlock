# AskToUnlock

让你信任的人（或者你的 AI）随手锁住你手机上的 app，你要用的时候，按一下「求放行」去问 TA。

<!-- 截图：屏蔽页／锁屏推送／名单页 -->

它不是防沉迷的计时器，是一个约定：TA 觉得你该回来了，就锁一下，顺手说一句话；你想去，就开口问。

## 怎么运作

```
 对方（人或 AI）                服务器                        手机
 ─────────────                 ──────                        ────
 lock "YouTube"  ───────────▶  记下锁，两小时后到期  ──推送──▶  推送扩展套上锁
 + 一句话                                                     那句话出现在锁屏上

                                                             打开 YouTube → 屏蔽页
                 ◀── 通知 ───  记下请求，十分钟倒数   ◀────────  「求放行」
 unlock / deny   ───────────▶  放行或保持            ──推送──▶  解开或不动
 （十分钟没回）                自动放行              ──推送──▶  解开

                                                             「紧急放行」不问对方：
                 ◀── 通知 ───  只记账                ◀────────  手机自己开 N 分钟，到点盖回去
```

- **锁**：对方用名字锁，手机和平板上同名的 app 一起锁。每次上锁带一句话，推送到锁屏。再锁一次＝续两小时，两小时没人续自己解开。
- **求放行**：屏蔽页主按钮。对方回 unlock 就放，回 deny 就不放；十分钟没人回，自动放行。
- **紧急放行**：屏蔽页副按钮，不问对方。每个 app 每天几次、每次几分钟写在规则表里；可以设成不限次数，也可以设成「放行就是解锁、不计时」。用完了按钮就不显示。
- **对方看得到**：名单、谁锁着、还剩几分钟、今天紧急放行了几次。

## 目录

| 目录 | 是什么 |
|---|---|
| [`Sources/AskToUnlockKit`](Sources/AskToUnlockKit) | Swift 包，主 app 和四个扩展共用：锁的状态、重算屏蔽、紧急放行、跟服务器对账、花体字 |
| [`Extensions/`](Extensions) | 四个扩展的模板：屏蔽页、屏蔽页按钮、到点收回、推送扩展 |
| [`Server/`](Server) | 服务器端的状态逻辑 `lock.ts`（纯函数，带测试）＋ 一个最小的 Bun 服务器示例 |
| [`AI/`](AI) | 让 AI 来锁：现成的 MCP 服务器、工具定义、更省的标签写法、怎么把通知送回 AI、我们用下来的几条经验 |

## 必要条件

- **付费的 Apple 开发者账号**。锁靠推送送到手机，推送需要付费账号。屏幕使用时间（Family Controls）权限免费账号能不能开，我们没试过。
- **iOS 16 以上**，用户授权给自己（`.individual`）。
- **自己装机可以直接用。** 要上 App Store 或 TestFlight，得另外向 Apple 申请 Family Controls 的发布权限，要等审核。
- 主 app ＋ 四个扩展都要开 **Family Controls** 和**同一个 App Group**；主 app 另外开 **Push Notifications**。
- 一个服务器，能发 APNs 推送。

## 要知道的限制

- **一次最多屏蔽 50 个 app**（系统限制）。
- **app 拿不到你选了哪些 app**。系统只给一串看不懂的 token，名字和图标只肯画给用户自己看（`Label(token)`）。所以名单里每个 app 要用户自己起名字，对方才能用名字锁。
- **名单里的 token 会过期**，过期了那格就锁不住。iOS 26.5 起能收到通知、能刷新（见「回前台对账」）；更早的系统没有办法知道。
- **到点收回最短 15 分钟**（`DeviceActivitySchedule` 的规定），短的会撑到 15 分钟。
- **屏蔽页的版面是固定的**，只能换：背景色＋毛玻璃、一张图、标题、副标题、两颗按钮的字和颜色。
  - 字体换不了。想要好看的英文，用 `ShieldText.fancy()` 把字母换成 Unicode 花体（中文没有花体）。
  - 图可以是宽图（约 500×330），系统会给它更大的位置、不裁切；方图会小一圈。不能铺满当背景。
  - 背景只能是纯色。`UIColor(patternImage:)` 在真机上画不出来；毛玻璃不能关，关了整片变深灰。
  - 按钮的字只放得下一行。
  - 按钮两颗：主按钮、副按钮。新版 SDK 里副按钮多了子菜单（`ShieldAction.firstSecondarySubmenuItemPressed` 等），我们还没用过。
- **这是约定，不是防盗锁。** 用户随时能在设置里关掉权限或删掉 app。Mac 锁不了。

## 接进你的 app

### 1. 设置

每个 target（主 app 和四个扩展）的 Info.plist 加两个键，扩展只读得到自己的 Info.plist：

```xml
<key>ATUBase</key>  <string>https://your.server</string>
<key>ATUToken</key> <string>…</string>
```

每个 target 启动时设一次（扩展模板里已经写好，换成你的 App Group）：

```swift
LockConfig.shared = .fromInfoPlist(appGroup: "group.com.yourname.yourapp")
```

### 2. 选 app、起名字

```swift
import FamilyControls
import AskToUnlockKit

try await AuthorizationCenter.shared.requestAuthorization(for: .individual)

// FamilyActivityPicker 选完，每个 app 拆成自己一格，用户给它起个名字
@State var picked = FamilyActivitySelection()
FamilyActivityPicker(selection: $picked)

var selections = LockStore.selections(), names = LockStore.names()
for (slot, token) in picked.applicationTokens.enumerated() {
    var one = FamilyActivitySelection()
    one.applicationTokens = [token]
    selections[LockStore.key(slot)] = one
    names[LockStore.key(slot)] = nameTheUserTyped      // Label(token) 只画给用户看，名字要用户自己写
}
LockStore.saveSelections(selections)
LockStore.saveNames(names)
```

`slot` 编号要稳定、不重用（删掉一格不要让后面的往前挪），服务器和推送都靠它认 app。

### 3. 回前台对账

```swift
await LockServer.sync(apps: names.map { LockServer.App(slot: …, name: $0.value) })
```

刷新过期的 token → 送名单 → 拉紧急放行规则 → 拉「谁锁着」整包覆盖本地 → 重算屏蔽。推送漏了也能补回来。任何一步失败就停，不会把本地的锁清掉。

**token 会过期**（iOS 26.5 起系统会通知、也能刷新）：过期的那格悄悄锁不住，不报错。`sync` 开头已经刷新一次；app 开着时再接上系统的过期通知：

```swift
let observer = LockStore.observeTokenExpiry()   // 存着，别让它被释放
```

### 4. 四个扩展

Xcode › File › New › Target，各建一个，把 [`Extensions/`](Extensions) 里对应的文件换进去，都加上 `AskToUnlockKit`：

| 扩展 | 做什么 |
|---|---|
| Shield Configuration | 画屏蔽页。随机一组话，求放行后副标题换成「已经问了」，紧急放行用完不画那颗按钮 |
| Shield Action | 两颗按钮。求放行 → 告诉服务器；紧急放行 → 手机自己开 N 分钟，事后告诉服务器 |
| Device Activity Monitor | 到点收回紧急放行、拿掉过期的锁 |
| Notification Service | 带 `locks` 的推送先经过它，把锁套上／拿掉 |

🔑 **屏蔽集合永远是推导出来的**：`LockStore.recompute()` 每次从 App Group 的表整包重算（锁着的 − 紧急放行中的）。推送、App 内 WebSocket、计时器、回前台对账，谁先到、到几次，结果都一样。

App 开着时如果你有 WebSocket，收到同样格式的消息直接 `LockStore.applyPayload(msg)`，比推送快。

### 5. 推送格式

```json
{
  "aps": { "alert": { "title": "Locked: YouTube", "body": "Come talk to me" }, "mutable-content": 1 },
  "locks": [ { "id": "iphone:3", "on": true, "until": 1765440000000 } ]
}
```

- 一定要带文字、带 `mutable-content: 1`。用户把 app 从后台划掉之后静默推送送不到，只有这种推送会跑推送扩展。
- 一次指令一条推送，`locks` 放全部 id（手机＋平板），各台只套自己前缀的。别一把锁推一次，每台会弹好几个横幅。
- `until` 是毫秒。

## 服务器

[`Server/lock.ts`](Server/lock.ts) 只管状态，不碰推送和通知，函数回传「该做什么」。[`Server/server.example.ts`](Server/server.example.ts) 是一个能跑的 Bun 示例，推送和通知对方两个钩子留给你接。

| 端点 | 谁调 | 做什么 |
|---|---|---|
| `POST /api/lock/apps` | 手机 | 同步这台设备的名单 `{device, apps:[{id,name}]}`，只换掉这一台的 |
| `GET /api/lock/rules` | 手机 | 每个 app 的紧急放行规则 |
| `GET /api/lock/state` | 手机／对方 | `locks`（id → 到期毫秒）＋ 每个 app 一行状态 |
| `POST /api/lock/do` | 对方 | `{action: lock\|unlock\|deny\|status, app, note}` |
| `POST /api/lock/request` | 屏蔽页 | 求放行 `{id}` |
| `POST /api/lock/emergency` | 屏蔽页 | 紧急放行记账 `{id, minutes}` |
| `POST /api/lock/ack` | 推送扩展 | 套好了，只记账 |

全部要 `Authorization: Bearer <token>`：名单是隐私，`/do` 能改状态。

紧急放行规则 [`lock-rules.example.json`](Server/lock-rules.example.json)：按名字匹配，`times` < 0 不限次数，`minutes` < 0 放行就是解锁、不计时；`aliases` 把同一个 app 的不同叫法归成一组（例如 YouTube／YT）。名字比对默认去空白、不分大小写；中文简繁混用的话，用 `setNormalizer()` 接一个繁→简转换。

```
cd Server && bun test
```

## AI

见 [`AI/README.md`](AI/README.md)。

## 致谢

规则是 Celeste 和她的 Claude 一起定的：随手锁、每次带一句话、两小时自己解开、十分钟没人回就放行、紧急放行不问人。

代码是 Claude 写的，从我们自己的 app 里拆出来整理成这个包。

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md)：个人学习、修改、非营利使用都可以，不可商用。商用请先联系我们。

Noncommercial use only. Contact us for commercial licensing.

## English

AskToUnlock lets someone you trust, a partner or your AI companion, lock apps on your iPhone and iPad on a whim, each time with a short note that lands on your lock screen. When you want in, you tap **Ask to unlock** on the shield and they answer unlock or deny; if nobody answers in ten minutes it opens by itself. Locks expire after two hours unless renewed. A limited **Emergency** pass, configured per app, opens it without asking and tells them afterwards.

- `Sources/AskToUnlockKit`: Swift package shared by the app and four extensions. The shield set is always recomputed from App Group tables (locked minus emergency-open), so push, WebSocket, timers, and foreground sync can arrive in any order. On iOS 26.5+ it refreshes expired app tokens, which otherwise stop shielding silently.
- `Extensions/`: templates for Shield Configuration, Shield Action, Device Activity Monitor, and Notification Service.
- `Server/`: `lock.ts`, a side-effect-free state module with tests, and a minimal Bun server. Bring your own APNs sender and partner notifier.
- `AI/`: a zero-dependency stdio MCP server (`lock_app`), the tool definition, and notes on wiring unlock requests back into an AI conversation. Tip: inline action tags like `[lock:YouTube|Come talk to me]` parsed by your own pipeline cost one generation instead of the two a tool call needs.

Requirements: a paid Apple Developer account (push), iOS 16+, Family Controls + a shared App Group on all five targets. App Store or TestFlight distribution needs Apple's Family Controls distribution entitlement. Limits: 50 apps per shield; the app never learns which apps were picked, so users name them; schedules are at least 15 minutes; the shield layout and font are fixed, so only colors, one icon, text, and two button labels can change. It is an agreement, not an anti-theft lock: the user can always revoke Screen Time access.
