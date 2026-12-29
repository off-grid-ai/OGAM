// swift-tools-version: 5.9
import PackageDescription

// Google's LiteRT-LM 0.21.0 for iOS: its Swift wrapper (Sources, copied unchanged from swift/ at tag v0.21.0,
// Apache 2.0) and its prebuilt engine. Depending on the repository itself makes every checkout and CI run clone
// more than 1 GB of history. To update: copy swift/*.swift without the tests, then the url and checksum from the
// tag's own Package.swift.
let package = Package(
  name: "LiteRTLM",
  platforms: [.iOS(.v15)],
  products: [.library(name: "LiteRTLM", targets: ["LiteRTLM"])],
  targets: [
    .binaryTarget(
      name: "CLiteRTLM",
      url: "https://github.com/google-ai-edge/LiteRT-LM/releases/download/v0.21.0/CLiteRTLM.xcframework.zip",
      checksum: "1bc82b9f478bd4dff4435adf8c23ebf499aa1891c44240a79476b916c7fa5ec5"
    ),
    .target(name: "LiteRTLM", dependencies: ["CLiteRTLM"], path: "Sources"),
  ]
)
