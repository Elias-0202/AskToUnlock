import Foundation

/// 主 app 和四个扩展共用的设置。每个 target 启动时（或第一次用之前）设一次 `LockConfig.shared`。
///
/// 服务器地址和 token 建议放进各 target 的 Info.plist（`ATUBase`／`ATUToken`），用 `fromInfoPlist()` 读，
/// 扩展进程拿不到主 app 内存里的东西，只看得到自己的 Info.plist 和 App Group。
public struct LockConfig: Sendable {
    /// App Group，主 app 和四个扩展都要加进同一个。
    public var appGroup: String
    /// `ManagedSettingsStore` 的名字。一个 app 里有别的屏蔽逻辑时，用不同名字互不干扰。
    public var storeName: String
    /// 服务器根地址，例如 `https://example.com`。nil ＝ 只在本机运作（没有求放行、没有远程上锁）。
    public var serverBase: URL?
    /// `Authorization: Bearer <token>`。
    public var serverToken: String?
    /// 「今天」按哪个时区算（紧急放行每天的次数）。
    public var timeZone: TimeZone
    /// 规则表里没写到的 app 默认几次、几分钟。`times` < 0 ＝ 不限次数；`minutes` < 0 ＝ 放行就是解开，不计时。
    public var defaultRule: EmergencyRule

    public init(appGroup: String,
                storeName: String = "asktounlock",
                serverBase: URL? = nil,
                serverToken: String? = nil,
                timeZone: TimeZone = .current,
                defaultRule: EmergencyRule = EmergencyRule(times: 3, minutes: 30)) {
        self.appGroup = appGroup
        self.storeName = storeName
        self.serverBase = serverBase
        self.serverToken = serverToken
        self.timeZone = timeZone
        self.defaultRule = defaultRule
    }

    /// 从当前 bundle 的 Info.plist 读 `ATUBase`／`ATUToken`。
    public static func fromInfoPlist(appGroup: String, storeName: String = "asktounlock") -> LockConfig {
        let info = Bundle.main.infoDictionary ?? [:]
        let base = (info["ATUBase"] as? String).flatMap { $0.isEmpty ? nil : URL(string: $0) }
        let token = (info["ATUToken"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        return LockConfig(appGroup: appGroup, storeName: storeName, serverBase: base, serverToken: token)
    }

    public static var shared = LockConfig(appGroup: "group.com.example.asktounlock")
}

public struct EmergencyRule: Codable, Equatable, Sendable {
    public var times: Int
    public var minutes: Int
    public init(times: Int, minutes: Int) { self.times = times; self.minutes = minutes }
}
