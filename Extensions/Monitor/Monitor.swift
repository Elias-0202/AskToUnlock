import DeviceActivity
import Foundation
import AskToUnlockKit

/// 到点收回：紧急放行到期（`em.<id>`）、锁到期（`exp.<id>`），都只是重算一次屏蔽集合。
/// Xcode：File › New › Target › Device Activity Monitor Extension。`NSExtensionPrincipalClass` 写 `$(PRODUCT_MODULE_NAME).Monitor`。
final class Monitor: DeviceActivityMonitor {
    override init() {
        LockConfig.shared = .fromInfoPlist(appGroup: "group.com.example.asktounlock")
        super.init()
    }

    override func intervalDidEnd(for activity: DeviceActivityName) {
        super.intervalDidEnd(for: activity)
        LockStore.handleIntervalEnd(activity)
    }
}
