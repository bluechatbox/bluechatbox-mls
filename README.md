# bluechatbox-mls

End-to-end encryption core for BlueChatBox's plugin agents' chats: **MLS (RFC 9420)** through
[mls-rs](https://github.com/awslabs/mls-rs) (Apache-2.0/MIT), cipher suite 1
(`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`), RustCrypto provider. One Rust API (`core/`)
exported to Swift, Kotlin and Python with UniFFI (`--features uniffi`) and to JavaScript with
wasm-bindgen (`--features wasm`), so the iPhone/Mac app, Android, the web app and the three plugins
(OpenClaw, Pi: wasm; Hermes: Python wheel) all run the same code. Design: project doc
`plugin-agent-e2e-mls-design-2026-12-05.md`.

## Spike (6 Dec 2026): results

`spike/build.sh` builds everything; `python3 spike/run.py` runs the cross-platform test: a Swift
worker (iPhone/Mac side), two Node/wasm workers (web, OpenClaw/Pi side) and Python workers (Hermes
side) share one group through a tiny stand-in for the server's `submit_commit` (one commit per epoch).

All checks pass:
- Python creates the group, Swift joins; Swift adds a wasm member, Python follows the commit.
- Every member reads every other member's messages (Swift ↔ wasm ↔ Python).
- Commit conflict: two members commit in the same epoch; the loser clears its pending commit and
  follows the winner; all four end on the same epoch.
- A message sent just before a commit still opens after it (previous-epoch secrets).
- Agent re-add after losing its state: the owner's device removes the old leaf and adds the new
  install; the new install talks again (about 30 ms of work), and the removed one can't read.
- 200 task-card-style updates: about 0.1 ms each to encrypt (Python) and decrypt (wasm).
- The wasm package loads through jiti from TypeScript (how Pi extensions and OpenClaw plugins load).
- The Python wheel installs into a fresh venv and imports (`bluechatbox_mls-0.1.0-py3-none-macosx_11_0_arm64.whl`:
  `py3-none`, so one wheel per OS/CPU serves every Python 3 version).

Sizes (release, `opt-level = "z"`, LTO, stripped; compressed = gzip -9, roughly what a download costs):

| Build | Raw | Compressed |
|---|---|---|
| iPhone (arm64 dylib) | 1.05 MB | 0.50 MB |
| Android arm64 `.so` | 1.33 MB | 0.63 MB |
| Android armv7 `.so` (budget phones) | 0.82 MB | 0.48 MB |
| wasm (web, OpenClaw, Pi) | 634 KB | 251 KB |
| Python wheel (macOS arm64) | 500 KB (already compressed) | |

All under the 2 MB target.

Not covered by the spike: running the Kotlin bindings (generated fine; needs a JVM/Android test), a
browser (same wasm; only loading differs), persisting MLS state across restarts (in-memory here),
Linux/x86 wheels (need CI), and the real server.

## License

Licensed under either of [Apache License 2.0](LICENSE-APACHE) or [MIT](LICENSE-MIT), at your option,
the same as mls-rs.

## Checking a build

Every push to `main` builds the wasm package (OpenClaw, Pi, web) and the Python wheels (Hermes) on
GitHub's servers from this source and attaches a signed build record (`.github/workflows/build.yml`).
To check that a `bcb_mls_bg.wasm` (for example the one inside a BlueChatBox plugin) came from this
repository:

```
gh attestation verify bcb_mls_bg.wasm --repo bluechatbox/bluechatbox-mls
```

Tags like `v0.1.0` also publish the files as a GitHub release.
