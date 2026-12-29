# bluechatbox-mls

The end-to-end encryption core used by BlueChatBox's Hermes plugin (`hermes-bluechatbox`): **MLS (RFC 9420)** through [mls-rs](https://github.com/awslabs/mls-rs), with Python bindings (module `bcb_mls`).

You don't need to install this yourself. The Hermes plugin declares it, and Hermes installs it when you turn the plugin on.

- Source and build: https://github.com/bluechatbox/bluechatbox-mls (Apache-2.0 OR MIT)
- Every wheel here is built by that repository's GitHub Actions and uploaded with PyPI trusted publishing. Each wheel also has a signed build attestation, which you can check with `gh attestation verify <wheel> --repo bluechatbox/bluechatbox-mls`.
- Wheels: macOS (Apple silicon and Intel), Linux (x86_64 and aarch64, also Alpine) and Windows (x86_64 and ARM).

BlueChatBox: https://bluechatbox.com
