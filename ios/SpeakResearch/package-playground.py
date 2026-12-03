"""Build an iPad app playground ZIP from the native Speak Research sources."""

import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


PROJECT = Path(__file__).resolve().parent
BUNDLE = "Speak Research.swiftpm"
MANIFEST = '''// swift-tools-version: 5.9
import AppleProductTypes
import PackageDescription

let package = Package(
    name: "Speak Research",
    platforms: [.iOS("17.0")],
    products: [
        .iOSApplication(
            name: "Speak Research",
            targets: ["AppModule"],
            bundleIdentifier: "net.skygrid.SpeakResearch.playground",
            displayVersion: "1.0",
            bundleVersion: "1",
            appIcon: .placeholder(icon: .pencil),
            accentColor: .presetColor(.blue),
            supportedDeviceFamilies: [.pad, .phone],
            supportedInterfaceOrientations: [
                .portrait, .landscapeLeft, .landscapeRight,
                .portraitUpsideDown(.when(deviceFamilies: [.pad]))
            ],
            capabilities: [
                .bluetoothAlways(purposeString: "Speak can discover nearby Bluetooth devices and display the radio signal strength of a device you select and connect.")
            ]
        )
    ],
    targets: [
        .executableTarget(name: "AppModule", dependencies: ["SpeakResearchCore"], path: "App"),
        .target(name: "SpeakResearchCore", path: "Sources/SpeakResearchCore")
    ]
)
'''


def write_playground(output: Path) -> None:
    files = {"Package.swift": MANIFEST.encode()}
    for folder in (PROJECT / "App", PROJECT / "Sources" / "SpeakResearchCore"):
        sources = sorted(folder.rglob("*.swift"))
        if not sources:
            raise FileNotFoundError(f"No Swift sources found in {folder}")
        for source in sources:
            files[source.relative_to(PROJECT).as_posix()] = source.read_bytes()

    with ZipFile(output, "w") as archive:
        for path, content in files.items():
            # Stable timestamps and modes make the same source revision reproducible.
            entry = ZipInfo(f"{BUNDLE}/{path}")
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, content, compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Destination ZIP file")
    write_playground(parser.parse_args().output)
