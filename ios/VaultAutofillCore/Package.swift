// swift-tools-version:5.9
// The Vault autofill core: where the phone vault lives, how its sealed file opens, which logins fit
// a site and what the system's QuickType list may hold. Pure Swift with no UIKit or React Native, so
// `swift test` checks it on a Mac. The app target and the AutoFill extension compile these same
// files (see ios/OffgridMobile.xcodeproj); Sodium comes from CocoaPods there and from SwiftPM here.
import PackageDescription

let package = Package(
  name: "VaultAutofillCore",
  platforms: [.iOS(.v17), .macOS(.v13)],
  products: [.library(name: "VaultAutofillCore", targets: ["VaultAutofillCore"])],
  dependencies: [
    .package(url: "https://github.com/jedisct1/swift-sodium.git", exact: "0.9.1"),
  ],
  targets: [
    .target(
      name: "VaultAutofillCore",
      dependencies: [.product(name: "Sodium", package: "swift-sodium")]
    ),
    .testTarget(
      name: "VaultAutofillCoreTests",
      dependencies: ["VaultAutofillCore"],
      resources: [.copy("Fixtures")]
    ),
  ]
)
