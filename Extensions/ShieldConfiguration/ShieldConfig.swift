import ManagedSettings
import ManagedSettingsUI
import UIKit
import AskToUnlockKit

/// 被锁的 app 打开时那张屏蔽页。
/// Xcode：File › New › Target › Shield Configuration Extension，把这个文件换进去。
/// Info.plist 的 `NSExtensionPrincipalClass` 写 `$(PRODUCT_MODULE_NAME).ShieldConfig`。
///
/// 能改的只有：背景色＋毛玻璃、一张图、标题、副标题、两颗按钮的字和颜色。字体不能换。
final class ShieldConfig: ShieldConfigurationDataSource {
    override init() {
        LockConfig.shared = .fromInfoPlist(appGroup: "group.com.example.asktounlock")
        super.init()
    }

    override func configuration(shielding application: Application) -> ShieldConfiguration {
        make(application.token)
    }
    override func configuration(shielding application: Application, in category: ActivityCategory) -> ShieldConfiguration {
        make(application.token)
    }

    /// 每次随机一组：大字、小字。换成你们自己的话。
    static let lines: [(String, String)] = [
        ("Caught you", "Come back to me"),
        ("Not now", "Talk to me first"),
        ("Where are you going?", "I'm right here"),
        ("That can wait", "Ask me first"),
    ]

    /// 🔴 背景只能是纯色：`UIColor(patternImage:)` 在真机上不画图案，毛玻璃底下只透出被锁的 app。
    /// 🔴 `backgroundBlurStyle` 不要设 nil：没有毛玻璃时连纯色都不画，整片深灰。
    static let bg = UIColor(red: 0xF7 / 255, green: 0xF2 / 255, blue: 0xEC / 255, alpha: 1)
    static let accent = UIColor(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255, alpha: 1)
    static let ink = UIColor(red: 0x3D / 255, green: 0x30 / 255, blue: 0x2A / 255, alpha: 1)

    private func make(_ token: ApplicationToken?) -> ShieldConfiguration {
        let pick = Self.lines.randomElement() ?? ("Caught you", "Come back to me")
        var sub = pick.1
        var second: ShieldConfiguration.Label? = nil
        if let token, let id = LockStore.id(for: token) {
            if LockStore.requested(id) {
                sub = "Asked. Free in ten minutes if no answer"
            }
            let left = LockStore.emergencyLeft(id), mins = LockStore.rule(id).minutes
            if left != 0 {
                // 按钮只放得下一行，次数写在副标题第二行
                let len = mins < 0 ? "" : " · \(ShieldText.word(mins)) min"
                second = .init(text: ShieldText.fancy("Emergency\(len)"), color: Self.ink)
                if left > 1 { sub += "\n\(ShieldText.word(left).capitalized) emergency passes left" }
            } else {
                sub += "\nNo emergency passes left today"
            }
        }
        return ShieldConfiguration(
            backgroundBlurStyle: .systemUltraThinMaterialLight,
            backgroundColor: Self.bg,
            // 宽图（约 500×330）系统会给更大的位置，不裁切；方图会小一圈。放进这个扩展自己的 Assets。
            icon: UIImage(named: "shield") ?? UIImage(systemName: "heart.fill")?.withTintColor(Self.accent, renderingMode: .alwaysOriginal),
            title: .init(text: ShieldText.fancy(pick.0), color: Self.ink),
            subtitle: .init(text: ShieldText.fancy(sub), color: Self.ink.withAlphaComponent(0.7)),
            primaryButtonLabel: .init(text: ShieldText.fancy("Please"), color: .white),
            primaryButtonBackgroundColor: Self.accent,
            secondaryButtonLabel: second)
    }
}
