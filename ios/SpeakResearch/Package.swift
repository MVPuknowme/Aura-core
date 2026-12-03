// swift-tools-version: 5.10

import PackageDescription

let package = Package(
    name: "SpeakResearchCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "SpeakResearchCore", targets: ["SpeakResearchCore"])],
    targets: [
        .target(name: "SpeakResearchCore"),
        .testTarget(name: "SpeakResearchCoreTests", dependencies: ["SpeakResearchCore"]),
    ]
)
