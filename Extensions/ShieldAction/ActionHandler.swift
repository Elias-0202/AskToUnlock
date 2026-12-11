import ManagedSettings
import Foundation
import AskToUnlockKit

/// 屏蔽页上两颗按钮。
/// Xcode：File › New › Target › Shield Action Extension。`NSExtensionPrincipalClass` 写 `$(PRODUCT_MODULE_NAME).ActionHandler`。
///
/// - 主按钮「求放行」：告诉服务器去叫对方；屏蔽页留着、副标题换成「已经问了」（回 `.defer` 系统会重新要一次屏蔽页）。
///   对方十分钟不回，服务器自己放行。
/// - 副按钮「紧急放行」：不问对方，手机自己开 N 分钟，到点 Monitor 扩展收回，事后通知对方。次数用完这颗按钮不会画出来。
final class ActionHandler: ShieldActionDelegate {
    override init() {
        LockConfig.shared = .fromInfoPlist(appGroup: "group.com.example.asktounlock")
        super.init()
    }

    override func handle(action: ShieldAction, for application: ApplicationToken,
                         completionHandler: @escaping (ShieldActionResponse) -> Void) {
        guard let id = LockStore.id(for: application) else { completionHandler(.close); return }
        switch action {
        case .primaryButtonPressed:
            LockStore.markRequested(id)
            LockServer.requestUnlock(id)
            completionHandler(.defer)
        case .secondaryButtonPressed:
            let r = LockStore.useEmergency(id)
            if r.ok { LockServer.reportEmergency(id, minutes: r.minutes) }
            completionHandler(r.ok ? .none : .defer)
        default:
            // 新版 SDK 多了副按钮的子菜单（`firstSecondarySubmenuItemPressed` 等），这里没用到
            completionHandler(.close)
        }
    }

    override func handle(action: ShieldAction, for webDomain: WebDomainToken,
                         completionHandler: @escaping (ShieldActionResponse) -> Void) { completionHandler(.close) }
    override func handle(action: ShieldAction, for category: ActivityCategoryToken,
                         completionHandler: @escaping (ShieldActionResponse) -> Void) { completionHandler(.close) }
}
