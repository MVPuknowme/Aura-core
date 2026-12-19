// swift-tools-version: 5.10
import PackageDescription

// The app and macOS tests use Apple's system CryptoKit. Linux CI uses the
// API-compatible Swift Crypto package only for exercising the wire contract.
var packages: [Package.Dependency] = []
var libraries: [Target.Dependency] = []
#if os(Linux)
packages = [.package(url: "https://github.com/apple/swift-crypto.git", exact: "3.15.1")]
libraries = [.product(name: "Crypto", package: "swift-crypto")]
#endif

let package = Package(
    name: "SKYGRIDLinkCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    dependencies: packages,
    targets: [
        .target(name: "SKYGRIDLinkCore", dependencies: libraries, path: "Core"),
        .testTarget(name: "LinkTests", dependencies: ["SKYGRIDLinkCore"], path: "Tests")
    ]
)
