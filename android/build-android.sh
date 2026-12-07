#!/bin/bash
# Builds the Android libraries (arm64-v8a for nearly all phones and the emulator on Apple silicon,
# armeabi-v7a for budget phones) plus the UniFFI Kotlin file, and copies them into bcb-android:
#   app/src/main/jniLibs/<abi>/libbcb_mls.so  and  app/src/main/java/uniffi/bcb_mls/bcb_mls.kt
# Needs Homebrew's rustup (targets aarch64-linux-android, armv7-linux-androideabi) and android-ndk.
# The Kotlin file needs JNA in the app (net.java.dev.jna:jna:<v>@aar). Takes a few minutes (LTO).
set -euo pipefail
export PATH="/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
cd "$(dirname "$0")/../core"
APP=${BCB_ANDROID:-$HOME/Desktop/bcb-android}
OUT=../android/out; rm -rf $OUT; mkdir -p $OUT/jniLibs/arm64-v8a $OUT/jniLibs/armeabi-v7a $OUT/kotlin
T=/opt/homebrew/share/android-ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$T/aarch64-linux-android28-clang CC_aarch64_linux_android=$T/aarch64-linux-android28-clang AR_aarch64_linux_android=$T/llvm-ar \
  cargo build --release --features uniffi --lib --target aarch64-linux-android
CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER=$T/armv7a-linux-androideabi28-clang CC_armv7_linux_androideabi=$T/armv7a-linux-androideabi28-clang AR_armv7_linux_androideabi=$T/llvm-ar \
  cargo build --release --features uniffi --lib --target armv7-linux-androideabi
cp target/aarch64-linux-android/release/libbcb_mls.so $OUT/jniLibs/arm64-v8a/
cp target/armv7-linux-androideabi/release/libbcb_mls.so $OUT/jniLibs/armeabi-v7a/
cargo build --release --features uniffi --lib
cargo run -q --release --features uniffi --bin uniffi-bindgen -- generate --library target/release/libbcb_mls.dylib --language kotlin --out-dir $OUT/kotlin
if [ -d "$APP/app" ]; then
  mkdir -p "$APP/app/src/main/jniLibs" "$APP/app/src/main/java/uniffi/bcb_mls"
  cp -R $OUT/jniLibs/* "$APP/app/src/main/jniLibs/"
  cp $OUT/kotlin/uniffi/bcb_mls/bcb_mls.kt "$APP/app/src/main/java/uniffi/bcb_mls/"
  echo "copied into $APP"
fi
ls -la $OUT/jniLibs/*/
