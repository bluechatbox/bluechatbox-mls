#!/bin/bash
# Builds everything the spike uses, on a Mac with Homebrew's rustup, wasm-pack, maturin and android-ndk.
set -e
export PATH="/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:$PATH"
cd "$(dirname "$0")/../core"
OUT=../spike/out; mkdir -p $OUT/python $OUT/swift $OUT/kotlin
cargo build --release --features uniffi
BG="cargo run -q --release --features uniffi --bin uniffi-bindgen -- generate --library target/release/libbcb_mls.dylib"
$BG --language python --out-dir $OUT/python && cp target/release/libbcb_mls.dylib $OUT/python/
$BG --language swift --out-dir $OUT/swift
$BG --language kotlin --out-dir $OUT/kotlin
(cd $OUT/swift && cp ../../swift_worker.swift main.swift && swiftc -O -Xcc -fmodule-map-file=bcb_mlsFFI.modulemap -I . bcb_mls.swift main.swift \
  -L ../../../core/target/release -lbcb_mls -Xlinker -rpath -Xlinker "$PWD/../../../core/target/release" -o ../swift_worker)
wasm-pack build --release --target nodejs --out-dir $OUT/node --out-name bcb_mls --no-typescript -- --features wasm
maturin build --release --out $OUT/wheels
# Phones (sizes only)
cargo build --release --features uniffi --lib --target aarch64-apple-ios
T=/opt/homebrew/share/android-ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$T/aarch64-linux-android28-clang CC_aarch64_linux_android=$T/aarch64-linux-android28-clang AR_aarch64_linux_android=$T/llvm-ar \
  cargo build --release --features uniffi --lib --target aarch64-linux-android
CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER=$T/armv7a-linux-androideabi28-clang CC_armv7_linux_androideabi=$T/armv7a-linux-androideabi28-clang AR_armv7_linux_androideabi=$T/llvm-ar \
  cargo build --release --features uniffi --lib --target armv7-linux-androideabi
