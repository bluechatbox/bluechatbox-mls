#!/bin/bash
# Builds BcbMls.xcframework (iPhone, iPhone simulator, Mac Catalyst) plus the UniFFI Swift file.
# Output: apple/out/bcb_mlsFFI.xcframework and apple/out/bcb_mls.swift. The iOS app copies both.
# Needs Homebrew's rustup with the targets below and Xcode. Takes a few minutes (LTO).
set -euo pipefail
export PATH="/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export IPHONEOS_DEPLOYMENT_TARGET=26.0
cd "$(dirname "$0")/../core"
OUT=../apple/out; rm -rf $OUT; mkdir -p $OUT
for t in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios aarch64-apple-ios-macabi x86_64-apple-ios-macabi; do
  rustup target add $t >/dev/null 2>&1 || true
  cargo build --release --features uniffi --lib --target $t
done
cargo build --release --features uniffi --lib
cargo run -q --release --features uniffi --bin uniffi-bindgen -- generate --library target/release/libbcb_mls.dylib --language swift --out-dir $OUT/gen
cp $OUT/gen/bcb_mls.swift $OUT/
# Dynamic frameworks (about 1 MB each; a static library would be 80 MB per slice to keep in git).
NAME=bcb_mlsFFI
plist() { # $1 = path, $2 = platform, $3 = extra keys
cat > "$1" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleExecutable</key><string>$NAME</string>
<key>CFBundleIdentifier</key><string>com.bluechatbox.mls</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>$NAME</string>
<key>CFBundlePackageType</key><string>FMWK</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleSupportedPlatforms</key><array><string>$2</string></array>
$3
</dict></plist>
PL
}
modulemap() { printf 'framework module %s {\n  header "%s.h"\n  export *\n}\n' $NAME $NAME > "$1"; }
flat() { # $1 = dir, $2 = binary, $3 = platform
  local F=$1/$NAME.framework; mkdir -p $F/Headers $F/Modules
  cp $2 $F/$NAME; install_name_tool -id @rpath/$NAME.framework/$NAME $F/$NAME
  cp $OUT/gen/$NAME.h $F/Headers/; modulemap $F/Modules/module.modulemap
  plist $F/Info.plist $3 "<key>MinimumOSVersion</key><string>$IPHONEOS_DEPLOYMENT_TARGET</string>"
}
mkdir -p $OUT/dev $OUT/sim $OUT/cat
flat $OUT/dev target/aarch64-apple-ios/release/libbcb_mls.dylib iPhoneOS
lipo -create target/aarch64-apple-ios-sim/release/libbcb_mls.dylib target/x86_64-apple-ios/release/libbcb_mls.dylib -output $OUT/sim.dylib
flat $OUT/sim $OUT/sim.dylib iPhoneSimulator
# Mac Catalyst: the Mac's versioned bundle layout.
F=$OUT/cat/$NAME.framework; V=$F/Versions/A; mkdir -p $V/Headers $V/Modules $V/Resources
lipo -create target/aarch64-apple-ios-macabi/release/libbcb_mls.dylib target/x86_64-apple-ios-macabi/release/libbcb_mls.dylib -output $V/$NAME
install_name_tool -id @rpath/$NAME.framework/Versions/A/$NAME $V/$NAME
cp $OUT/gen/$NAME.h $V/Headers/; modulemap $V/Modules/module.modulemap
plist $V/Resources/Info.plist MacOSX ""
ln -s A $F/Versions/Current
for x in $NAME Headers Modules Resources; do ln -s Versions/Current/$x $F/$x; done
xcodebuild -create-xcframework \
  -framework $OUT/dev/$NAME.framework -framework $OUT/sim/$NAME.framework -framework $OUT/cat/$NAME.framework \
  -output $OUT/$NAME.xcframework
rm -rf $OUT/gen $OUT/dev $OUT/sim $OUT/cat $OUT/sim.dylib
du -sh $OUT/$NAME.xcframework/*
echo DONE
