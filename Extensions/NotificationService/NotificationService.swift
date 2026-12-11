import UserNotifications
import AskToUnlockKit

/// 推送扩展：带 `locks` 的推送先经过这里，把锁套上／拿掉，再照常显示通知。
/// Xcode：File › New › Target › Notification Service Extension。
///
/// 🔑 为什么在这里套：用户把 app 从后台划掉之后，静默推送根本送不到；
/// 带文字、`mutable-content: 1` 的推送不管 app 死活都会跑这个扩展。对方上锁时本来就要说一句话，那句话就是这条推送。
/// 其他推送原样放行。
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        LockConfig.shared = .fromInfoPlist(appGroup: "group.com.example.asktounlock")
        let info = request.content.userInfo
        if info["locks"] != nil {
            let done = Set(LockStore.applyPayload(info))
            for l in (info["locks"] as? [[String: Any]]) ?? [] {
                guard let id = l["id"] as? String, done.contains(id) else { continue }
                LockServer.ack(id, on: (l["on"] as? Bool) ?? false)
            }
        }
        contentHandler(request.content)
    }
}
