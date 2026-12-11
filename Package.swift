// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "AskToUnlock",
    platforms: [.iOS(.v16)],
    products: [.library(name: "AskToUnlockKit", targets: ["AskToUnlockKit"])],
    targets: [.target(name: "AskToUnlockKit")]
)
