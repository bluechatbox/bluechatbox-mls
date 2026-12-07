//! BlueChatBox end-to-end encryption core (spike, 6 Dec 2026).
//!
//! One Rust API over mls-rs (RFC 9420, cipher suite 1, RustCrypto provider), exported to
//! Swift/Kotlin/Python with UniFFI (`--features uniffi`) and to JavaScript with wasm-bindgen
//! (`--features wasm`), so every platform runs the same code and makes the same choices.

use std::collections::HashMap;

use mls_rs::client_builder::{BaseConfig, WithCryptoProvider, WithIdentityProvider};
use mls_rs::group::ReceivedMessage;
use mls_rs::identity::basic::{BasicCredential, BasicIdentityProvider};
use mls_rs::identity::SigningIdentity;
use mls_rs::mls_rs_codec::{MlsDecode, MlsEncode};
use mls_rs::GroupStateStorage as _;
use mls_rs_core::group::{EpochRecord, GroupState};
use mls_rs_core::key_package::KeyPackageData;
use mls_rs_core::crypto::{SignaturePublicKey, SignatureSecretKey};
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
    identity: Vec<u8>,
    secret: Vec<u8>,
    public: Vec<u8>,
}

/// Everything a device needs to carry on after a restart: its signing key, its unused key packages'
/// secrets and every group's state with the prior epochs kept for late messages. Secret: store it
/// as carefully as a password (app sandbox / private files, never in a backup).
#[derive(mls_rs_codec::MlsEncode, mls_rs_codec::MlsDecode, mls_rs_codec::MlsSize)]
struct Snapshot {
    version: u8,
    identity: Vec<u8>,
    secret: Vec<u8>,
    public: Vec<u8>,
    key_packages: Vec<(Vec<u8>, KeyPackageData)>,
    groups: Vec<SavedGroup>,
}
#[derive(mls_rs_codec::MlsEncode, mls_rs_codec::MlsDecode, mls_rs_codec::MlsSize)]
struct SavedGroup { id: Vec<u8>, state: Vec<u8>, epochs: Vec<(u64, Vec<u8>)> }

impl Core {
    /// `identity`: who this device is (spike: "user_id/device_id" bytes).
    pub fn new(identity: &[u8]) -> Result<Self, String> {
        let crypto = RustCryptoProvider::default();
        let suite = crypto.cipher_suite_provider(SUITE).ok_or("cipher suite not supported")?;
        let (secret, public) = suite.signature_key_generate().map_err(err)?;
        Ok(Self::with_keys(identity.to_vec(), secret.as_bytes().to_vec(), public.as_bytes().to_vec()))
    }

    fn with_keys(identity: Vec<u8>, secret: Vec<u8>, public: Vec<u8>) -> Self {
        let signing = SigningIdentity::new(BasicCredential::new(identity.clone()).into_credential(), SignaturePublicKey::new(public.clone()));
        let client = Client::builder()
            .crypto_provider(RustCryptoProvider::default())
            .identity_provider(BasicIdentityProvider)
            .signing_identity(signing, SignatureSecretKey::new(secret.clone()), SUITE)
            .build();
        Self { client, groups: HashMap::new(), identity, secret, public }
    }

    /// The device's whole state, to save after every change (`export`) and load at start (`restore`).
    pub fn export(&mut self) -> Result<Vec<u8>, String> {
        for g in self.groups.values_mut() { g.write_to_storage().map_err(err)?; }
        let storage = self.client.group_state_storage();
        let mut groups = Vec::new();
        for id in storage.stored_groups() {
            let Some(state) = storage.state(&id).map_err(err)? else { continue };
            let mut epochs = Vec::new();
            if let Some(max) = storage.max_epoch_id(&id).map_err(err)? {
                let mut e = max;
                while let Some(data) = storage.epoch(&id, e).map_err(err)? {
                    epochs.push((e, data.to_vec()));
                    if e == 0 { break; }
                    e -= 1;
                }
            }
            groups.push(SavedGroup { id, state: state.to_vec(), epochs });
        }
        let snap = Snapshot {
            version: 1, identity: self.identity.clone(), secret: self.secret.clone(), public: self.public.clone(),
            key_packages: self.client.key_package_store().key_packages(), groups,
        };
        snap.mls_encode_to_vec().map_err(err)
    }

    pub fn restore(saved: &[u8]) -> Result<Self, String> {
        let snap = Snapshot::mls_decode(&mut &*saved).map_err(err)?;
        if snap.version != 1 { return Err("unknown saved state version".into()); }
        let core = Self::with_keys(snap.identity, snap.secret, snap.public);
        let kps = core.client.key_package_store();
        for (id, data) in snap.key_packages { kps.insert(id, data); }
        let mut storage = core.client.group_state_storage();
        for g in snap.groups {
            let mut epochs: Vec<EpochRecord> = g.epochs.into_iter().map(|(id, data)| EpochRecord::new(id, data.into())).collect();
            epochs.sort_by_key(|e| e.id);
            storage.write(GroupState { id: g.id, data: g.state.into() }, epochs, Vec::new()).map_err(err)?;
        }
        Ok(core)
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
        if !self.groups.contains_key(group_id) {
            // Restored from a snapshot: load it on first use.
            let g = self.client.load_group(group_id).map_err(|_| "no such group".to_string())?;
            self.groups.insert(group_id.to_vec(), g);
        }
        Ok(self.groups.get_mut(group_id).unwrap())
    }

    pub fn has_group(&mut self, group_id: &[u8]) -> bool { self.group(group_id).is_ok() }

    /// Forgets a group on this device (the server started the pair's group afresh: 0154). The next
    /// sync joins the new one or creates it. Saved by the next `export`.
    pub fn delete_group(&mut self, group_id: &[u8]) {
        self.groups.remove(group_id);
        self.client.group_state_storage().delete_group(group_id);
    }

    pub fn add_member(&mut self, group_id: &[u8], key_package: &[u8]) -> Result<CommitOut, String> {
        let kp = MlsMessage::mls_decode(&mut &*key_package).map_err(err)?;
        let out = self.group(group_id)?.commit_builder().add_member(kp).map_err(err)?.build().map_err(err)?;
        Ok(CommitOut {
            commit: out.commit_message.mls_encode_to_vec().map_err(err)?,
            welcome: match out.welcome_messages.first() { Some(w) => Some(w.mls_encode_to_vec().map_err(err)?), None => None },
        })
    }

    /// Adds and removes several members in one commit (turning e2e on adds the agent and all the
    /// owner's other devices at once; a device change can do both). One welcome serves every new
    /// member.
    pub fn change_members(&mut self, group_id: &[u8], add: &[Vec<u8>], remove: &[Vec<u8>]) -> Result<CommitOut, String> {
        let group = self.group(group_id)?;
        let mut indexes = Vec::new();
        for identity in remove {
            let index = group.roster().members_iter()
                .find(|m| m.signing_identity.credential.as_basic().map(|b| b.identifier.as_slice()) == Some(identity.as_slice()))
                .map(|m| m.index)
                .ok_or("not a member")?;
            indexes.push(index);
        }
        let mut builder = group.commit_builder();
        for kp in add {
            builder = builder.add_member(MlsMessage::mls_decode(&mut &**kp).map_err(err)?).map_err(err)?;
        }
        for index in indexes { builder = builder.remove_member(index).map_err(err)?; }
        let out = builder.build().map_err(err)?;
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
    use std::sync::Mutex;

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
        #[uniffi::constructor]
        pub fn restore(saved: Vec<u8>) -> Result<Self, MlsError> { Ok(Self(Mutex::new(Core::restore(&saved).map_err(e)?))) }
        pub fn export(&self) -> Result<Vec<u8>, MlsError> { self.0.lock().unwrap().export().map_err(e) }
        pub fn has_group(&self, group_id: Vec<u8>) -> bool { self.0.lock().unwrap().has_group(&group_id) }
        pub fn delete_group(&self, group_id: Vec<u8>) { self.0.lock().unwrap().delete_group(&group_id) }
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
        pub fn change_members(&self, group_id: Vec<u8>, add: Vec<Vec<u8>>, remove: Vec<Vec<u8>>) -> Result<Commit, MlsError> {
            let c = self.0.lock().unwrap().change_members(&group_id, &add, &remove).map_err(e)?; Ok(Commit { commit: c.commit, welcome: c.welcome })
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
        pub fn restore(saved: &[u8]) -> Result<Device, JsError> { Ok(Device(Core::restore(saved).map_err(e)?)) }
        pub fn export(&mut self) -> Result<Vec<u8>, JsError> { self.0.export().map_err(e) }
        #[wasm_bindgen(js_name = hasGroup)] pub fn has_group(&mut self, group_id: &[u8]) -> bool { self.0.has_group(group_id) }
        #[wasm_bindgen(js_name = deleteGroup)] pub fn delete_group(&mut self, group_id: &[u8]) { self.0.delete_group(group_id) }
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
        /// add: key packages; remove: identities (as from members()). Arrays of Uint8Array.
        #[wasm_bindgen(js_name = changeMembers)]
        pub fn change_members(&mut self, group_id: &[u8], add: Vec<js_sys::Uint8Array>, remove: Vec<js_sys::Uint8Array>) -> Result<WasmCommit, JsError> {
            let add: Vec<Vec<u8>> = add.iter().map(|a| a.to_vec()).collect();
            let remove: Vec<Vec<u8>> = remove.iter().map(|a| a.to_vec()).collect();
            let c = self.0.change_members(group_id, &add, &remove).map_err(e)?; Ok(WasmCommit { commit: c.commit, welcome: c.welcome })
        }
        /// The group's members' identities ("user_id/device_id"), as UTF-8 strings.
        pub fn members(&mut self, group_id: &[u8]) -> Result<Vec<String>, JsError> {
            Ok(self.0.members(group_id).map_err(e)?.into_iter().map(|m| String::from_utf8_lossy(&m).into_owned()).collect())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn survives_a_restart() {
        let mut a = Core::new(b"tony/web").unwrap();
        let mut b = Core::new(b"agent/openclaw").unwrap();
        let g = b"chat".to_vec();
        a.create_group(&g).unwrap();
        let c = a.add_member(&g, &b.key_package().unwrap()).unwrap();
        a.apply_pending_commit(&g).unwrap();
        b.join(&c.welcome.unwrap()).unwrap();
        let m = a.encrypt(&g, b"before").unwrap();
        assert_eq!(b.process(&g, &m).unwrap().plaintext.unwrap(), b"before");
        // A key package made before the restart must still work after it.
        let kp_a2 = { let mut a2 = Core::new(b"tony/iphone").unwrap(); let kp = a2.key_package().unwrap(); (a2.export().unwrap(), kp) };
        let saved = a.export().unwrap();
        drop(a);
        let mut a = Core::restore(&saved).unwrap();
        assert!(a.has_group(&g));
        let m = b.encrypt(&g, b"while you were away").unwrap();
        assert_eq!(a.process(&g, &m).unwrap().plaintext.unwrap(), b"while you were away");
        let m = a.encrypt(&g, b"after").unwrap();
        assert_eq!(b.process(&g, &m).unwrap().plaintext.unwrap(), b"after");
        // A restored device joins with a key package it published before restarting.
        let mut iphone = Core::restore(&kp_a2.0).unwrap();
        let c = a.add_member(&g, &kp_a2.1).unwrap();
        a.apply_pending_commit(&g).unwrap();
        b.process(&g, &c.commit).unwrap();
        iphone.join(&c.welcome.unwrap()).unwrap();
        let m = iphone.encrypt(&g, b"hi from the restored iPhone").unwrap();
        assert_eq!(b.process(&g, &m).unwrap().plaintext.unwrap(), b"hi from the restored iPhone");
        // And again after more changes.
        let saved = a.export().unwrap();
        let mut a = Core::restore(&saved).unwrap();
        let m = iphone.encrypt(&g, b"x").unwrap();
        assert_eq!(a.process(&g, &m).unwrap().plaintext.unwrap(), b"x");
        assert_eq!(a.epoch(&g).unwrap(), 2);
    }
}
