#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
swift test
xcodegen generate
xcodebuild -project SKYGRIDLink.xcodeproj -scheme SKYGRIDLink \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath .build/Simulator CODE_SIGNING_ALLOWED=NO build
plist=".build/Simulator/Build/Products/Debug-iphonesimulator/SKYGRIDLink.app/Info.plist"
test -n "$(plutil -extract NSBluetoothAlwaysUsageDescription raw -o - "$plist")"
host="$(plutil -extract SKYGRIDBLEHost raw -o - "$plist")"
test -z "$host"
if plutil -extract UIBackgroundModes json -o - "$plist" >/dev/null 2>&1; then
  echo 'Unexpected background permission' >&2
  exit 1
fi
