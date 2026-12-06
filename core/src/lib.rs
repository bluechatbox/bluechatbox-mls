//! BlueChatBox end-to-end encryption core (spike, 6 Dec 2026).
//!
//! One Rust API over mls-rs (RFC 9420, cipher suite 1, RustCrypto provider), exported to
//! Swift/Kotlin/Python with UniFFI (`--features uniffi`) and to JavaScript with wasm-bindgen
//! (`--features wasm`), so every platform runs the same code and makes the same choices.

use std::collections::HashMap;
use std::sync::Mutex;

use mls_rs::client_builder::{BaseConfig, WithCryptoProvider, WithIdentityProvider};
use mls_rs::group::ReceivedMessage;
use mls_rs::identity::basic::{BasicCredential, BasicIdentityProvider};
use mls_rs::identity::SigningIdentity;
use mls_rs::mls_rs_codec::{MlsDecode, MlsEncode};
use mls_rs::{CipherSuite, CipherSuiteProvider, Client, CryptoProvider, Group, MlsMessage};
use mls_rs_crypto_rustcrypto::RustCryptoProvider;

type Cfg = WithIdentityProvider<BasicIdentityProvider, WithCryptoProvider<RustCryptoProvider, BaseConfig>>;
const SUITE: CipherSuite = CipherSuite::CURVE25519_AES128;

fn err<E: std::fmt::Debug>(e: E) -> String { format!("{e:?}") }

/// A commit made by this device: send `commit` to the group, `welcome` (if any) to the new member.
/// It takes effect here only after `apply_pending_commit` (once the server accepted it).
pub struct CommitOut { pub commit: Vec<u8>, pub welcome: Option<Vec<u8>> }

/// What an incoming message turned out to be.
pub struct Incoming {
    /// "app" (a message: `plaintext` set), "commit" (the group changed), or "other".
    pub kind: String,
    pub plaintext: Option<Vec<u8>>,
    pub epoch: u64,
}

pub struct Core {
    client: Client<Cfg>,
    groups: HashMap<Vec<u8>, Group<Cfg>>,
}

impl Core {
    /// `identity`: who this device is (spike: "user_id/device_id" bytes).
    pub fn new(identity: &[u8]) -> Result<Self, String> {
        let crypto = RustCryptoProvider::default();
        let suite = crypto.cipher_suite_provider(SUITE).ok_or("cipher suite not supported")?;
        let (secret, public) = suite.signature_key_generate().map_err(err)?;
        let signing = SigningIdentity::new(BasicCredential::new(identity.to_vec()).into_credential(), public);
        let client = Client::builder()
            .crypto_provider(crypto)
            .identity_provider(BasicIdentityProvider)
            .signing_identity(signing, secret, SUITE)
            .build();
        Ok(Self { client, groups: HashMap::new() })
    }

    pub fn key_package(&self) -> Result<Vec<u8>, String> {
        let kp = self.client.generate_key_package_message(Default::default(), Default::default(), None).map_err(err)?;
        kp.mls_encode_to_vec().map_err(err)
    }

    pub fn create_group(&mut self, group_id: &[u8]) -> Result<(), String> {
        let group = self.client
            .create_group_with_id(group_id.to_vec(), Default::default(), Default::default(), None)
            .map_err(err)?;
        self.groups.insert(group_id.to_vec(), group);
        Ok(())
    }

    fn group(&mut self, group_id: &[u8]) -> Result<&mut Group<Cfg>, String> {
        self.groups.get_mut(group_id).ok_or_else(|| "no such group".to_string())
    }

    pub fn add_member(&mut self, group_id: &[u8], key_package: &[u8]) -> Result<CommitOut, String> {
        let kp = MlsMessage::mls_decode(&mut &*key_package).map_err(err)?;
        let out = self.group(group_id)?.commit_builder().add_member(kp).map_err(err)?.build().map_err(err)?;
        Ok(CommitOut {
            commit: out.commit_message.mls_encode_to_vec().map_err(err)?,
            welcome: match out.welcome_messages.first() { Some(w) => Some(w.mls_encode_to_vec().map_err(err)?), None => None },
        })
    }

    /// Removes the member whose credential is `identity`.
    pub fn remove_member(&mut self, group_id: &[u8], identity: &[u8]) -> Result<CommitOut, String> {
        let group = self.group(group_id)?;
        let index = group.roster().members_iter()
            .find(|m| m.signing_identity.credential.as_basic().map(|b| b.identifier.as_slice()) == Some(identity))
            .map(|m| m.index)
            .ok_or("not a member")?;
        let out = group.commit_builder().remove_member(index).map_err(err)?.build().map_err(err)?;
        Ok(CommitOut { commit: out.commit_message.mls_encode_to_vec().map_err(err)?, welcome: None })
    }

    pub fn apply_pending_commit(&mut self, group_id: &[u8]) -> Result<(), String> {
        self.group(group_id)?.apply_pending_commit().map_err(err)?;
        Ok(())
    }

    /// The server refused our commit (someone else's won): forget it, process theirs, try again.
    pub fn clear_pending_commit(&mut self, group_id: &[u8]) -> Result<(), String> {
        self.group(group_id)?.clear_pending_commit();
        Ok(())
    }

    /// Joins from a welcome; returns the group id.
    pub fn join(&mut self, welcome: &[u8]) -> Result<Vec<u8>, String> {
        let w = MlsMessage::mls_decode(&mut &*welcome).map_err(err)?;
        let (group, _) = self.client.join_group(None, &w, None).map_err(err)?;
        let id = group.group_id().to_vec();
        self.groups.insert(id.clone(), group);
        Ok(id)
    }

    pub fn encrypt(&mut self, group_id: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let msg = self.group(group_id)?.encrypt_application_message(plaintext, Default::default()).map_err(err)?;
        msg.mls_encode_to_vec().map_err(err)
    }

    pub fn process(&mut self, group_id: &[u8], message: &[u8]) -> Result<Incoming, String> {
        let msg = MlsMessage::mls_decode(&mut &*message).map_err(err)?;
        let group = self.group(group_id)?;
        let received = group.process_incoming_message(msg).map_err(err)?;
        let epoch = group.current_epoch();
        Ok(match received {
            ReceivedMessage::ApplicationMessage(app) => Incoming { kind: "app".into(), plaintext: Some(app.data().to_vec()), epoch },
            ReceivedMessage::Commit(_) => Incoming { kind: "commit".into(), plaintext: None, epoch },
            _ => Incoming { kind: "other".into(), plaintext: None, epoch },
        })
    }

    pub fn epoch(&mut self, group_id: &[u8]) -> Result<u64, String> { Ok(self.group(group_id)?.current_epoch()) }

    pub fn members(&mut self, group_id: &[u8]) -> Result<Vec<Vec<u8>>, String> {
        Ok(self.group(group_id)?.roster().members_iter()
            .filter_map(|m| m.signing_identity.credential.as_basic().map(|b| b.identifier.clone()))
            .collect())
    }
}

// ---------- UniFFI: Swift, Kotlin, Python ----------
#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!("bcb_mls");
#[cfg(feature = "uniffi")]
mod ffi {
    use super::*;

    #[derive(Debug, uniffi::Error)]
    pub enum MlsError { Failed { reason: String } }
    impl std::fmt::Display for MlsError { fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { match self { Self::Failed { reason } => write!(f, "{reason}") } } }
    impl std::error::Error for MlsError {}
    fn e(reason: String) -> MlsError { MlsError::Failed { reason } }

    #[derive(uniffi::Record)]
    pub struct Commit { pub commit: Vec<u8>, pub welcome: Option<Vec<u8>> }
    #[derive(uniffi::Record)]
    pub struct Received { pub kind: String, pub plaintext: Option<Vec<u8>>, pub epoch: u64 }

    #[derive(uniffi::Object)]
    pub struct Device(Mutex<Core>);

    #[uniffi::export]
    impl Device {
        #[uniffi::constructor]
        pub fn new(identity: Vec<u8>) -> Result<Self, MlsError> { Ok(Self(Mutex::new(Core::new(&identity).map_err(e)?))) }
        pub fn key_package(&self) -> Result<Vec<u8>, MlsError> { self.0.lock().unwrap().key_package().map_err(e) }
        pub fn create_group(&self, group_id: Vec<u8>) -> Result<(), MlsError> { self.0.lock().unwrap().create_group(&group_id).map_err(e) }
        pub fn add_member(&self, group_id: Vec<u8>, key_package: Vec<u8>) -> Result<Commit, MlsError> {
            let c = self.0.lock().unwrap().add_member(&group_id, &key_package).map_err(e)?; Ok(Commit { commit: c.commit, welcome: c.welcome })
        }
        pub fn remove_member(&self, group_id: Vec<u8>, identity: Vec<u8>) -> Result<Commit, MlsError> {
            let c = self.0.lock().unwrap().remove_member(&group_id, &identity).map_err(e)?; Ok(Commit { commit: c.commit, welcome: c.welcome })
        }
        pub fn apply_pending_commit(&self, group_id: Vec<u8>) -> Result<(), MlsError> { self.0.lock().unwrap().apply_pending_commit(&group_id).map_err(e) }
        pub fn clear_pending_commit(&self, group_id: Vec<u8>) -> Result<(), MlsError> { self.0.lock().unwrap().clear_pending_commit(&group_id).map_err(e) }
        pub fn join(&self, welcome: Vec<u8>) -> Result<Vec<u8>, MlsError> { self.0.lock().unwrap().join(&welcome).map_err(e) }
        pub fn encrypt(&self, group_id: Vec<u8>, plaintext: Vec<u8>) -> Result<Vec<u8>, MlsError> { self.0.lock().unwrap().encrypt(&group_id, &plaintext).map_err(e) }
        pub fn process(&self, group_id: Vec<u8>, message: Vec<u8>) -> Result<Received, MlsError> {
            let r = self.0.lock().unwrap().process(&group_id, &message).map_err(e)?; Ok(Received { kind: r.kind, plaintext: r.plaintext, epoch: r.epoch })
        }
        pub fn epoch(&self, group_id: Vec<u8>) -> Result<u64, MlsError> { self.0.lock().unwrap().epoch(&group_id).map_err(e) }
        pub fn members(&self, group_id: Vec<u8>) -> Result<Vec<Vec<u8>>, MlsError> { self.0.lock().unwrap().members(&group_id).map_err(e) }
    }
}

// ---------- wasm-bindgen: web, OpenClaw, Pi ----------
#[cfg(feature = "wasm")]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;

    fn e(s: String) -> JsError { JsError::new(&s) }

    #[wasm_bindgen]
    pub struct WasmCommit { commit: Vec<u8>, welcome: Option<Vec<u8>> }
    #[wasm_bindgen]
    impl WasmCommit {
        #[wasm_bindgen(getter)] pub fn commit(&self) -> Vec<u8> { self.commit.clone() }
        #[wasm_bindgen(getter)] pub fn welcome(&self) -> Option<Vec<u8>> { self.welcome.clone() }
    }
    #[wasm_bindgen]
    pub struct WasmReceived { kind: String, plaintext: Option<Vec<u8>>, epoch: u64 }
    #[wasm_bindgen]
    impl WasmReceived {
        #[wasm_bindgen(getter)] pub fn kind(&self) -> String { self.kind.clone() }
        #[wasm_bindgen(getter)] pub fn plaintext(&self) -> Option<Vec<u8>> { self.plaintext.clone() }
        #[wasm_bindgen(getter)] pub fn epoch(&self) -> u64 { self.epoch }
    }

    #[wasm_bindgen]
    pub struct Device(Core);
    #[wasm_bindgen]
    impl Device {
        #[wasm_bindgen(constructor)]
        pub fn new(identity: &[u8]) -> Result<Device, JsError> { Ok(Device(Core::new(identity).map_err(e)?)) }
        #[wasm_bindgen(js_name = keyPackage)] pub fn key_package(&self) -> Result<Vec<u8>, JsError> { self.0.key_package().map_err(e) }
        #[wasm_bindgen(js_name = createGroup)] pub fn create_group(&mut self, group_id: &[u8]) -> Result<(), JsError> { self.0.create_group(group_id).map_err(e) }
        #[wasm_bindgen(js_name = addMember)] pub fn add_member(&mut self, group_id: &[u8], kp: &[u8]) -> Result<WasmCommit, JsError> {
            let c = self.0.add_member(group_id, kp).map_err(e)?; Ok(WasmCommit { commit: c.commit, welcome: c.welcome })
        }
        #[wasm_bindgen(js_name = removeMember)] pub fn remove_member(&mut self, group_id: &[u8], identity: &[u8]) -> Result<WasmCommit, JsError> {
            let c = self.0.remove_member(group_id, identity).map_err(e)?; Ok(WasmCommit { commit: c.commit, welcome: c.welcome })
        }
        #[wasm_bindgen(js_name = applyPendingCommit)] pub fn apply_pending_commit(&mut self, group_id: &[u8]) -> Result<(), JsError> { self.0.apply_pending_commit(group_id).map_err(e) }
        #[wasm_bindgen(js_name = clearPendingCommit)] pub fn clear_pending_commit(&mut self, group_id: &[u8]) -> Result<(), JsError> { self.0.clear_pending_commit(group_id).map_err(e) }
        pub fn join(&mut self, welcome: &[u8]) -> Result<Vec<u8>, JsError> { self.0.join(welcome).map_err(e) }
        pub fn encrypt(&mut self, group_id: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, JsError> { self.0.encrypt(group_id, plaintext).map_err(e) }
        pub fn process(&mut self, group_id: &[u8], message: &[u8]) -> Result<WasmReceived, JsError> {
            let r = self.0.process(group_id, message).map_err(e)?; Ok(WasmReceived { kind: r.kind, plaintext: r.plaintext, epoch: r.epoch })
        }
        pub fn epoch(&mut self, group_id: &[u8]) -> Result<u64, JsError> { self.0.epoch(group_id).map_err(e) }
    }
}
