import Foundation
import UIKit
import ManagedSettings
import FamilyControls
import DeviceActivity

/// 锁的全部状态都在 App Group 里，主 app 和四个扩展读写同一份。
///
/// 🔑 屏蔽集合是**推导出来的**：`recompute()` 每次都从表里整包重算
/// （锁着且没过期的 − 紧急放行中且没过期的），不做一笔一笔的加减。
/// 推送、App 内的 WebSocket、到点的计时器、回前台对账，谁先到、到几次结果都一样，不会把状态弄反。
///
/// App Group 里的键：
/// - `atu.slots`  id → `FamilyActivitySelection` 的 JSON（主 app 写）
/// - `atu.names`  id → 用户给这个 app 起的名字
/// - `atu.on`     id → 锁到期时刻（epoch 秒）
/// - `atu.emopen` id → 紧急放行到期时刻（epoch 秒）
/// - `atu.rules`  id → [次数, 分钟]（从服务器拉）
/// - `atu.emuse`  日期 → id → 今天用了几次
/// - `atu.req`    id → 按下「求放行」的时刻
public enum LockStore {
    static var config: LockConfig { LockConfig.shared }
    static var d: UserDefaults? { UserDefaults(suiteName: config.appGroup) }
    static var store: ManagedSettingsStore { ManagedSettingsStore(named: .init(config.storeName)) }

    /// id 带设备前缀（`iphone:3`／`ipad:0`）：两台设备各有一份名单、各自从 0 数，
    /// 不带前缀的话同步到服务器会互相盖掉，推送「锁 3 号」也会锁错台。
    /// 推送发给所有设备，前缀不是自己的那台什么都不动。
    /// ⚠️ 不要用 `userInterfaceIdiom` 判断：只声明 iPhone 的 app 装在 iPad 上跑的是兼容模式，idiom 回 `.phone`。
    public static let device: String = UIDevice.current.model.lowercased().contains("ipad") ? "ipad" : "iphone"
    public static func key(_ slot: Int) -> String { "\(device):\(slot)" }
    public static func isMine(_ id: String) -> Bool { !id.contains(":") || id.hasPrefix(device + ":") }

    // MARK: 表

    public static func selections() -> [String: FamilyActivitySelection] {
        guard let raw = d?.dictionary(forKey: "atu.slots") as? [String: Data] else { return [:] }
        var out: [String: FamilyActivitySelection] = [:]
        for (k, v) in raw { if let s = try? JSONDecoder().decode(FamilyActivitySelection.self, from: v) { out[k] = s } }
        return out
    }
    public static func saveSelections(_ m: [String: FamilyActivitySelection]) {
        var raw: [String: Data] = [:]
        for (k, v) in m { if let data = try? JSONEncoder().encode(v) { raw[k] = data } }
        d?.set(raw, forKey: "atu.slots")
    }
    public static func names() -> [String: String] { d?.dictionary(forKey: "atu.names") as? [String: String] ?? [:] }
    public static func saveNames(_ m: [String: String]) { d?.set(m, forKey: "atu.names") }

    static func map(_ key: String) -> [String: Double] { d?.dictionary(forKey: key) as? [String: Double] ?? [:] }
    static func setMap(_ key: String, _ m: [String: Double]) { d?.set(m, forKey: key) }

    /// 屏蔽页和按钮回调只拿得到 token，用它反查是哪个 id。
    public static func id(for token: ApplicationToken) -> String? {
        selections().first { $0.value.applicationTokens.contains(token) }?.key
    }

    // MARK: 状态

    /// 上锁／解锁。`until` 是 epoch 秒，≤ 0 时上锁默认两小时。解锁时顺手清掉紧急放行和求放行。
    public static func apply(id: String, on: Bool, until: Double) {
        var locks = map("atu.on")
        if on { locks[id] = until > 0 ? until : Date().timeIntervalSince1970 + 7200 } else { locks.removeValue(forKey: id) }
        setMap("atu.on", locks)
        if !on {
            var em = map("atu.emopen"); em.removeValue(forKey: id); setMap("atu.emopen", em)
            var rq = map("atu.req"); rq.removeValue(forKey: id); setMap("atu.req", rq)
        }
        recompute()
        if on, let u = locks[id] { schedule("exp.\(id)", until: u) }
    }

    /// 用服务器给的整包覆盖本地的锁（id → 到期 epoch 秒），再重算。回前台对账用。
    public static func replaceLocks(_ locks: [String: Double]) {
        setMap("atu.on", locks)
        recompute()
    }

    public static func lockedUntil(_ id: String) -> Double? {
        guard let u = map("atu.on")[id], u > Date().timeIntervalSince1970 else { return nil }
        return u
    }
    public static func emergencyUntil(_ id: String) -> Double? {
        guard let u = map("atu.emopen")[id], u > Date().timeIntervalSince1970 else { return nil }
        return u
    }

    /// 整包重算屏蔽集合。
    public static func recompute(now: Double = Date().timeIntervalSince1970) {
        let sel = selections()
        let locks = map("atu.on").filter { $0.value > now }
        let em = map("atu.emopen").filter { $0.value > now }
        setMap("atu.on", locks)
        setMap("atu.emopen", em)
        var tokens = Set<ApplicationToken>()
        for (id, _) in locks where em[id] == nil {
            if let s = sel[id] { tokens.formUnion(s.applicationTokens) }
        }
        store.shield.applications = tokens.isEmpty ? nil : tokens
    }

    // MARK: 求放行

    public static func markRequested(_ id: String) {
        var rq = map("atu.req"); rq[id] = Date().timeIntervalSince1970; setMap("atu.req", rq)
    }
    /// 最近 `window` 秒内按过「求放行」。
    public static func requested(_ id: String, within window: Double = 600) -> Bool {
        guard let t = map("atu.req")[id] else { return false }
        return Date().timeIntervalSince1970 - t < window
    }

    // MARK: 紧急放行

    public static func saveRules(_ m: [String: EmergencyRule]) {
        d?.set(m.mapValues { [$0.times, $0.minutes] }, forKey: "atu.rules")
    }
    public static func rule(_ id: String) -> EmergencyRule {
        let r = d?.dictionary(forKey: "atu.rules") as? [String: [Int]] ?? [:]
        guard let v = r[id], v.count == 2 else { return config.defaultRule }
        return EmergencyRule(times: v[0], minutes: v[1])
    }
    static func today() -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.timeZone = config.timeZone
        return f.string(from: Date())
    }
    public static func usedToday(_ id: String) -> Int {
        let u = d?.dictionary(forKey: "atu.emuse") as? [String: [String: Int]] ?? [:]
        return u[today()]?[id] ?? 0
    }
    /// 今天还剩几次；-1 ＝ 不限。
    public static func emergencyLeft(_ id: String) -> Int {
        let r = rule(id)
        return r.times < 0 ? -1 : max(0, r.times - usedToday(id))
    }

    /// 用掉一次紧急放行。计时的：开 N 分钟，到点由 Monitor 扩展收回；`minutes` < 0：直接解锁。
    /// 回 `ok == false` ＝ 今天没次数了。
    public static func useEmergency(_ id: String) -> (ok: Bool, minutes: Int) {
        let r = rule(id)
        guard r.times < 0 || usedToday(id) < r.times else { return (false, r.minutes) }
        var u = d?.dictionary(forKey: "atu.emuse") as? [String: [String: Int]] ?? [:]
        let t = today()
        var day = u[t] ?? [:]
        day[id] = (day[id] ?? 0) + 1
        u = [t: day]                                  // 只留今天
        d?.set(u, forKey: "atu.emuse")
        if r.minutes < 0 { apply(id: id, on: false, until: 0); return (true, r.minutes) }
        let until = Date().timeIntervalSince1970 + Double(r.minutes * 60)
        var em = map("atu.emopen"); em[id] = until; setMap("atu.emopen", em)
        recompute()
        schedule("em.\(id)", until: until)
        return (true, r.minutes)
    }

    // MARK: 计时器（Monitor 扩展收）

    /// 到点叫 Monitor 扩展起来重算：`em.<id>` 紧急放行到期、`exp.<id>` 锁到期。
    /// ⚠️ 系统规定一段至少 15 分钟，短于 15 分钟的会被撑到 15 分钟。
    public static func schedule(_ name: String, until: Double) {
        let cal = Calendar.current
        let start = Date()
        let end = max(Date(timeIntervalSince1970: until), start.addingTimeInterval(15 * 60 + 5))
        let comps: Set<Calendar.Component> = [.year, .month, .day, .hour, .minute, .second]
        let schedule = DeviceActivitySchedule(intervalStart: cal.dateComponents(comps, from: start),
                                              intervalEnd: cal.dateComponents(comps, from: end), repeats: false)
        let center = DeviceActivityCenter()
        let n = DeviceActivityName(name)
        center.stopMonitoring([n])
        try? center.startMonitoring(n, during: schedule)
    }

    /// Monitor 扩展的 `intervalDidEnd` 里调这个。认得返回 true。
    @discardableResult
    public static func handleIntervalEnd(_ activity: DeviceActivityName) -> Bool {
        let r = activity.rawValue
        if r.hasPrefix("em.") {
            var em = map("atu.emopen"); em.removeValue(forKey: String(r.dropFirst(3))); setMap("atu.emopen", em)
            recompute()
            return true
        }
        if r.hasPrefix("exp.") {
            let id = String(r.dropFirst(4))
            var locks = map("atu.on")
            // 锁被续过的话到期时刻已经往后挪，留着
            if let u = locks[id], u <= Date().timeIntervalSince1970 + 120 { locks.removeValue(forKey: id); setMap("atu.on", locks) }
            recompute()
            return true
        }
        return false
    }

    // MARK: token 过期

    /// 名单里每格的 token 交给系统刷新（iOS 26.5 起）。token 会过期，过期了那格就悄悄锁不住、不报错。
    /// 回前台对账前调一次；app 开着时再接 `observeTokenExpiry()`。回传换了几格、几格刷新失败。
    @discardableResult
    public static func refreshTokens() -> (changed: Int, failed: Int) {
        guard #available(iOS 26.5, *) else { return (0, 0) }
        var sel = selections(), changed = 0, failed = 0
        for (id, s) in sel {
            let old = Array(s.applicationTokens)
            guard !old.isEmpty else { continue }
            var fresh = old
            do { try ManagedSettingsStore.refresh(&fresh) } catch { failed += 1; continue }
            if Set(fresh) != Set(old) {
                var next = s
                next.applicationTokens = Set(fresh)
                sel[id] = next
                changed += 1
            }
        }
        if changed > 0 { saveSelections(sel); recompute() }
        return (changed, failed)
    }

    /// 系统说 token 过期了就当场刷新。只在 app 开着时收得到，没开的那段靠下次回前台的 `refreshTokens()`。
    public static func observeTokenExpiry() -> NSObjectProtocol? {
        guard #available(iOS 26.5, *) else { return nil }
        return NotificationCenter.default.addObserver(forName: ManagedSettingsStore.TokenExpiryMessage.name,
                                                      object: nil, queue: .main) { _ in refreshTokens() }
    }

    // MARK: 推送 / WebSocket 消息

    /// 套用一条锁指令：`{"locks": [{"id": "iphone:3", "on": true, "until": <epoch 毫秒>}]}`。
    /// 只处理本机前缀的 id。返回套了哪些。
    @discardableResult
    public static func applyPayload(_ info: [AnyHashable: Any]) -> [String] {
        let all = (info["locks"] as? [[String: Any]]) ?? []
        var done: [String] = []
        for l in all {
            guard let id = (l["id"] as? String) ?? (l["id"] as? NSNumber)?.stringValue, isMine(id) else { continue }
            let on = (l["on"] as? Bool) ?? ((l["on"] as? NSNumber)?.boolValue ?? false)
            let until = ((l["until"] as? NSNumber)?.doubleValue ?? 0) / 1000
            apply(id: id, on: on, until: until)
            done.append(id)
        }
        return done
    }
}
