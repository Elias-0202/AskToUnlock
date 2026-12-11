import Foundation

/// 跟服务器说话。端点见 `Server/README` 段落。
public enum LockServer {
    /// 扩展里用的同步 POST，最多等 `timeout` 秒。
    /// 🔴 扩展的回调一返回，系统就可能收掉进程；丢出去不等的请求会跟着死，而那在服务器那头跟「扩展不能上网」长得一样。
    @discardableResult
    public static func postSync(_ path: String, _ json: [String: Any], timeout: TimeInterval = 8) -> Bool {
        guard let req = request(path, json, timeout: timeout) else { return false }
        final class Box: @unchecked Sendable { var ok = false }
        let box = Box()
        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            box.ok = (resp as? HTTPURLResponse)?.statusCode == 200
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + timeout)
        return box.ok
    }

    /// 屏蔽页「求放行」：告诉服务器，服务器去叫对方。
    public static func requestUnlock(_ id: String) { postSync("/api/lock/request", ["id": id]) }
    /// 屏蔽页「紧急放行」：手机已经自己放开了，事后告诉服务器。
    public static func reportEmergency(_ id: String, minutes: Int) { postSync("/api/lock/emergency", ["id": id, "minutes": minutes]) }
    /// 推送扩展套完锁回一声（只记账）。
    public static func ack(_ id: String, on: Bool) { postSync("/api/lock/ack", ["id": id, "on": on, "by": "nse", "ok": true], timeout: 4) }

    public struct App: Sendable {
        public var slot: Int
        public var name: String
        public init(slot: Int, name: String) { self.slot = slot; self.name = name }
    }

    /// 主 app 回前台时调：刷新过期的 token → 送名单 → 拉紧急放行规则 → 拉「谁锁着」整包覆盖本地 → 重算。
    /// 🔴 任何一步失败就停，不清本地的锁：网络不好时宁可照旧锁着，也不要因为读不到就全放开。
    public static func sync(apps: [App]) async {
        LockStore.refreshTokens()
        let list = apps.map { ["id": LockStore.key($0.slot), "name": $0.name] }
        guard await call("/api/lock/apps", ["apps": list, "device": LockStore.device]) != nil else { return }
        if let r = await call("/api/lock/rules"), let rules = r["rules"] as? [String: [String: Any]] {
            var m: [String: EmergencyRule] = [:]
            for (id, v) in rules {
                m[id] = EmergencyRule(times: (v["times"] as? Int) ?? LockConfig.shared.defaultRule.times,
                                      minutes: (v["minutes"] as? Int) ?? LockConfig.shared.defaultRule.minutes)
            }
            LockStore.saveRules(m)
        }
        guard let st = await call("/api/lock/state"), let locks = st["locks"] as? [String: NSNumber] else { return }
        LockStore.replaceLocks(locks.mapValues { $0.doubleValue / 1000 })
    }

    static func request(_ path: String, _ json: [String: Any]?, timeout: TimeInterval = 15) -> URLRequest? {
        let cfg = LockConfig.shared
        guard let base = cfg.serverBase, let token = cfg.serverToken,
              let url = URL(string: path, relativeTo: base) else { return nil }
        var r = URLRequest(url: url)
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.timeoutInterval = timeout
        if let json {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try? JSONSerialization.data(withJSONObject: json)
        }
        return r
    }

    static func call(_ path: String, _ json: [String: Any]? = nil) async -> [String: Any]? {
        guard let r = request(path, json),
              let (data, resp) = try? await URLSession.shared.data(for: r),
              (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }
}
