// A scripted agent for testing the iPhone/Mac e2e client (and any owner client) against the live
// server: the "Side Test" agent of the calltest_a test account. Credentials come from files on the
// Mac's Desktop (made in earlier test sessions); nothing secret is kept here.
//
//   node apple/test-agent.mjs token        prints a fresh refresh token for calltest_a (for the simulator)
//   node apple/test-agent.mjs agent <chat>  registers the agent as an e2e device, then answers every
//                                           encrypted message from the owner with an encrypted echo
//   node apple/test-agent.mjs off <chat>    turns e2e off again (as the owner) and forgets the agent device
import fs from "node:fs"; import os from "node:os"; import crypto from "node:crypto"; import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { Device } = require("../spike/out/node/bcb_mls.js");
const HOME = os.homedir();
const env = Object.fromEntries(fs.readFileSync(`${HOME}/Desktop/bcb-web/.env`, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")]; }));
const SB = env.VITE_SUPABASE_URL, KEY = env.VITE_SUPABASE_PUBLISHABLE_KEY;
const creds = JSON.parse(fs.readFileSync(`${HOME}/Desktop/.bcb-calltest.json`, "utf8"));
const AF = process.env.AGENT_FILE || `${HOME}/Desktop/.bcb-sidetest-agent.json`;   // AGENT_FILE: another test agent
const STATE = `${HOME}/Desktop/.bcb-sidetest-e2e.json`;

async function owner() {
  const r = await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: KEY, "content-type": "application/json" }, body: JSON.stringify({ email: creds.a.email, password: creds.a.password }) });
  return r.json();
}
async function agent() {
  const a = JSON.parse(fs.readFileSync(AF, "utf8"));
  const r = await fetch(`${SB}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: { apikey: KEY, "content-type": "application/json" }, body: JSON.stringify({ refresh_token: a.refresh_token }) });
  const s = await r.json(); if (!s.access_token) throw new Error("refresh: " + JSON.stringify(s));
  a.refresh_token = s.refresh_token; a.access_token = s.access_token; a.user_id = s.user.id; fs.writeFileSync(AF, JSON.stringify(a));
  return a;
}
const H = (t) => ({ apikey: KEY, authorization: `Bearer ${t}`, "content-type": "application/json" });
async function rpc(t, fn, args = {}) {
  const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: H(t), body: JSON.stringify(args) });
  const x = await r.text(); let j; try { j = JSON.parse(x); } catch { j = x; }
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${typeof j === "object" ? j.message : j}`);
  return j;
}
const b64 = (u) => Buffer.from(u).toString("base64"), unb64 = (s) => new Uint8Array(Buffer.from(s, "base64"));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const [cmd, chat] = process.argv.slice(2);
if (cmd === "session") {
  // session: a whole calltest_a session as JSON (for a browser's localStorage in a web test).
  console.log(JSON.stringify(await owner()));
} else if (cmd === "token") {
  console.log((await owner()).refresh_token);
} else if (cmd === "off") {
  const o = await owner();
  log("off:", await rpc(o.access_token, "set_agent_e2e", { _chat: chat, _on: false }));
  if (fs.existsSync(STATE)) {
    const a = await agent();
    const st = JSON.parse(fs.readFileSync(STATE, "utf8"));
    await rpc(a.access_token, "mls_forget_device", { _device: st.device }).catch((e) => log(e.message));
    fs.rmSync(STATE);
  }
} else if (cmd === "reset") {
  // reset: the agent's plugin "reinstalled": its device is forgotten, the next start is a new one.
  const a = await agent();
  const st = JSON.parse(fs.readFileSync(STATE, "utf8"));
  await rpc(a.access_token, "mls_forget_device", { _device: st.device }).catch((e) => log(e.message));
  fs.rmSync(STATE);
  log("forgot", st.device);
} else if (cmd === "delete-side") {
  // delete-side <side chat id>…: the owner deletes leftover test side chats.
  const o = await owner();
  for (const id of process.argv.slice(3)) log("deleted", id, await rpc(o.access_token, "delete_side_chat", { _chat_id: id }).then(() => "ok", (e) => e.message));
} else if (cmd === "add-member") {
  // As the owner (calltest_a): add someone to a group, `add-member <group> <user id>`.
  const o = await owner();
  log("add", JSON.stringify(await rpc(o.access_token, "add_group_member", { _chat_id: chat, _user_id: process.argv[4] }).catch((e) => e.message)));
} else if (cmd === "ask") {
  // The agent asks its owner before acting for someone in a group (agent_ask_owner, 11 Dec 2026):
  // `AGENT_FILE=… ask <group> <requester user id> <tool> <summary…>`; add `--destructive` / `--read-only` / `--open-world` anywhere.
  const a = await agent();
  const args = process.argv.slice(4).filter((x) => !x.startsWith("--")), flags = process.argv.slice(4).filter((x) => x.startsWith("--"));
  const [requester, tool, ...summary] = args;
  log("ask", JSON.stringify(await rpc(a.access_token, "agent_ask_owner", { _chat_id: chat, _requester_id: requester, _tool: tool,
    _summary: summary.join(" "), _read_only: flags.includes("--read-only"), _destructive: flags.includes("--destructive"), _open_world: flags.includes("--open-world"),
    ...(flags.includes("--confirm") ? { _confirm: true } : {}),
    ...(flags.find((f) => f.startsWith("--details=")) ? { _details: flags.find((f) => f.startsWith("--details=")).slice(10) } : {}) })));
} else if (cmd === "post") {
  // A plain message from the agent into one of its chats (not encrypted): `post <chat> <text>`.
  const a = await agent();
  const r = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: H(a.access_token),
    body: JSON.stringify({ chat_id: chat, user_id: a.user_id, type: "post", content: process.argv.slice(4).join(" ") || "hello" }) });
  log("post", r.status, r.ok ? "ok" : await r.text());
} else if (cmd === "agent") {
  let a = await agent();
  let st = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { device: crypto.randomUUID(), snapshot: null };
  let d = st.snapshot ? Device.restore(unb64(st.snapshot)) : new Device(new TextEncoder().encode(`${a.user_id}/${st.device}`));
  const save = () => { st.snapshot = b64(d.export()); fs.writeFileSync(STATE, JSON.stringify(st)); };
  const pkgs = Array.from({ length: 5 }, () => b64(d.keyPackage()));
  log("published", await rpc(a.access_token, "mls_publish_key_packages", { _device: st.device, _platform: "other", _label: "test-agent.mjs", _packages: pkgs, _last_resort: b64(d.keyPackage()) }));
  save();
  const g = new TextEncoder().encode(chat);
  let ownerId = null, titleSeen = null;
  const seen = new Set();
  const until = Date.now() + 10 * 60_000;
  while (Date.now() < until) {
   // A server hiccup (seen 7 Dec: a statement timeout) skips one round instead of ending the agent.
   try {
    if (Date.now() % 600_000 < 3000) a = await agent();
    // Turned off and on again: the server started a new group (0154). Forget the old copy.
    const gen = (await rpc(a.access_token, "agent_e2e_state", { _chat: chat })).generation ?? 0;
    if ((st.gen ?? 0) !== gen) { if (d.hasGroup(g)) d.deleteGroup(g); log("new group, generation", gen); }
    if (st.gen !== gen) { st.gen = gen; save(); }
    if (!d.hasGroup(g)) {
      for (const w of await rpc(a.access_token, "mls_my_welcomes", { _device: st.device })) {
        if (w.group_chat_id !== chat) continue;
        try { d.join(unb64(w.welcome)); log("joined at epoch", w.epoch + 1); } catch (e) { log("stale welcome", e.message ?? e); }
        await rpc(a.access_token, "mls_ack_welcome", { _id: w.id });
        save();
      }
    }
    if (d.hasGroup(g)) {
      for (const c of await rpc(a.access_token, "mls_commits_since", { _chat: chat, _from_epoch: Number(d.epoch(g)) })) {
        if (c.epoch === Number(d.epoch(g))) { d.process(g, unb64(c.commit)); log("commit -> epoch", Number(d.epoch(g))); save(); }
      }
      // Like a real plugin (protocol doc, "Found 7 Dec"): let in devices that are waiting and take
      // out ones that are gone, so a new owner device gets in while only the agent is online.
      if (Date.now() - (st.reconciledAt ?? 0) > 10_000) {
        st.reconciledAt = Date.now();
        try {
          const state = await rpc(a.access_token, "agent_e2e_state", { _chat: chat });
          if (state.on) {
            ownerId ??= await (async () => { const c = (await (await fetch(`${SB}/rest/v1/chats?select=dm_user_low,dm_user_high&id=eq.${chat}`, { headers: H(a.access_token) })).json())[0]; return c.dm_user_low === a.user_id ? c.dm_user_high : c.dm_user_low; })();
            const want = [];
            for (const u of [ownerId, a.user_id]) for (const x of await rpc(a.access_token, "mls_devices_of", { _user: u })) want.push({ u, dev: x.device_id, id: `${u}/${x.device_id}` });
            const have = new Set(d.members(g));   // identities, already strings
            const missing = want.filter((w) => !have.has(w.id));
            const gone = [...have].filter((id) => !want.some((w) => w.id === id) && id !== `${a.user_id}/${st.device}`);
            const adds = [];
            for (const m of missing) { try { adds.push({ m, kp: unb64(await rpc(a.access_token, "mls_claim_key_package", { _user: m.u, _device: m.dev })) }); } catch { /* none left */ } }
            if (adds.length || gone.length) {
              const epoch = Number(d.epoch(g));
              const c = d.changeMembers(g, adds.map((x) => x.kp), gone.map((id) => new TextEncoder().encode(id)));
              try {
                await rpc(a.access_token, "mls_submit_commit", { _chat: chat, _device: st.device, _epoch: epoch, _commit: b64(c.commit),
                  _welcomes: c.welcome ? adds.map((x) => ({ user_id: x.m.u, device_id: x.m.dev, welcome: b64(c.welcome) })) : [] });
                d.applyPendingCommit(g); save();
                log("roster: added", adds.map((x) => x.m.id).join(", ") || "-", "removed", gone.join(", ") || "-", "-> epoch", Number(d.epoch(g)));
              } catch (e) { d.clearPendingCommit(g); log("roster commit refused:", e.message); }
            }
          }
        } catch (e) { log("reconcile:", e.message ?? e); }
      }
      // Side-chat titles: log each encrypted one this device can (or can't) read (a title sent before
      // this device joined can't be; the owner's app sends them again when it lets a device in).
      if (Date.now() - (st.titlesAt ?? 0) > 5_000) {
        st.titlesAt = Date.now();
        titleSeen ??= new Map();
        try {
          for (const c of (await rpc(a.access_token, "agent_list_chats", {})).chats ?? []) {
            const msg = c.title_e2e?.msg;
            if (!msg || titleSeen.has(msg)) continue;
            let out;
            try { const got = d.process(g, unb64(msg)); save(); out = JSON.parse(new TextDecoder().decode(got.plaintext)).title; }
            catch (e) { out = `unreadable (${e.message ?? e})`; }
            titleSeen.set(msg, out);
            log("side chat", c.chat_id, "title:", out);
          }
        } catch (e) { log("titles:", e.message ?? e); }
      }
      const r = await fetch(`${SB}/rest/v1/messages?select=id,user_id,seq,content,payload,type,target_message_id&chat_id=eq.${chat}&type=in.(post,edit)&order=seq.desc&limit=10`, { headers: H(a.access_token) });
      const rows = (await r.json()).reverse();
      for (const m of rows) {
        if (seen.has(m.id) || m.user_id === a.user_id || !m.payload?.e2e) { seen.add(m.id); continue; }
        seen.add(m.id);
        let text, atts = [], cards = {}, poll = null;
        try {
          const got = d.process(g, unb64(m.payload.e2e.msg)); save();
          const body = JSON.parse(new TextDecoder().decode(got.plaintext));
          text = body.text; atts = (body.attachments ?? []).filter((x) => (m.payload.e2e_files ?? []).includes(x.id));
          // A location or contact card inside: echoed back inside the answer too.
          for (const k of ["location", "contact", "meeting_point"]) if (body[k] != null) cards[k] = body[k];
          if (body.poll && m.payload.poll_e2e) poll = body.poll;
          // An encrypted edit from the owner: answered as "echo: edited: …", quoting the edited post.
          if (m.type === "edit") { text = `edited: ${text}`; m.id = m.target_message_id; atts = []; }
        } catch (e) { log("can't read", m.id, e.message ?? e); continue; }
        log("owner said:", JSON.stringify(text), "| files:", atts.length, "| server stored:", JSON.stringify(m.content));
        // A view-once photo (0155): a direct read is refused; open it once, then a second open is refused.
        if (m.payload.e2e_view_once) {
          for (const x of atts) {
            const direct = await fetch(`${SB}/storage/v1/object/sign/e2e-files/${chat}/${x.id}`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ expiresIn: 60 }) });
            log("view-once: direct read refused:", !direct.ok);
            const path = await rpc(a.access_token, "open_view_once_e2e", { _message_id: m.id });
            const s2 = await (await fetch(`${SB}/storage/v1/object/sign/e2e-files/${path}`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ expiresIn: 60 }) })).json();
            const enc = Buffer.from(await (await fetch(`${SB}/storage/v1${s2.signedURL}`)).arrayBuffer());
            const dc = crypto.createDecipheriv("aes-256-gcm", Buffer.from(x.key, "base64"), Buffer.from(x.nonce, "base64"));
            dc.setAuthTag(enc.subarray(-16));
            const plain = Buffer.concat([dc.update(enc.subarray(0, -16)), dc.final()]);
            const again = await rpc(a.access_token, "open_view_once_e2e", { _message_id: m.id }).then(() => "opened twice!", (e) => e.message);
            log("view-once: opened", plain.length, "bytes; second open:", again);
            text = `viewed once (${plain.length} bytes)`;
          }
          atts = [];
        }
        // An encrypted poll (0155): read it, vote for the first option.
        if (poll) {
          const voted = await rpc(a.access_token, "vote_poll", { _message_id: m.id, _option_ids: [1] }).then(() => "ok", (e) => e.message);
          log("poll:", JSON.stringify(poll.question), poll.options.map((o) => o.text).join(" / "), "| voted 1:", voted);
          text = `voted for "${poll.options[0]?.text}" in "${poll.question}"`;
        }
        // Files: download, check, decrypt; send each back re-encrypted with a new key.
        const back = [];
        for (const x of atts) {
          const s = await (await fetch(`${SB}/storage/v1/object/sign/e2e-files/${chat}/${x.id}`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ expiresIn: 600 }) })).json();
          const enc = Buffer.from(await (await fetch(`${SB}/storage/v1${s.signedURL}`)).arrayBuffer());
          if (crypto.createHash("sha256").update(enc).digest("base64") !== x.sha256) { log("file checksum wrong", x.id); continue; }
          const dc = crypto.createDecipheriv("aes-256-gcm", Buffer.from(x.key, "base64"), Buffer.from(x.nonce, "base64"));
          dc.setAuthTag(enc.subarray(-16));
          const plain = Buffer.concat([dc.update(enc.subarray(0, -16)), dc.final()]);
          log("got file", x.kind, x.name, plain.length, "bytes", x.width ?? "", x.height ?? "", x.preview ? `preview ${x.preview.mime} ${Buffer.from(x.preview.data, "base64").length} B` : "no preview");
          const key = crypto.randomBytes(32), nonce = crypto.randomBytes(12);
          const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
          const out = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
          const begun = await rpc(a.access_token, "e2e_file_begin", { _chat: chat, _size: out.length });
          const up = await fetch(`${SB}/storage/v1/object/e2e-files/${begun.path}`, { method: "POST", headers: { apikey: KEY, authorization: `Bearer ${a.access_token}`, "content-type": "application/octet-stream" }, body: out });
          if (!up.ok) { log("upload failed", await up.text()); continue; }
          back.push({ ...x, id: begun.file_id, key: key.toString("base64"), nonce: nonce.toString("base64"), sha256: crypto.createHash("sha256").update(out).digest("base64"), name: `echo-${x.name ?? "file"}` });
        }
        // "buttons" / "task" in the owner's text: the echo carries quick-reply buttons / a task card
        // (finished by an encrypted edit 3 s later), inside the encrypted body.
        // "stream": the echo arrives like a streamed reply: a post with only its start (streaming: true),
        // then 3 s later a final edit with the whole text (streaming_done: true), which is when the server pushes.
        const stream = /stream/i.test(text);
        // REPLY_DELAY_MS: wait before replying, so the owner's phone can be asleep by then (12 Dec 2026).
        if (process.env.REPLY_DELAY_MS) await new Promise((r) => setTimeout(r, Number(process.env.REPLY_DELAY_MS)));
        if (stream) {
          const e0 = Number(d.epoch(g));
          const m0 = d.encrypt(g, new TextEncoder().encode(JSON.stringify({ chat_id: chat, text: "echo:", reply_to: m.id }))); save();
          const p0 = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: { ...H(a.access_token), prefer: "return=representation" },
            body: JSON.stringify({ chat_id: chat, user_id: a.user_id, type: "post", content: "🔒 Encrypted message", payload: { e2e: { v: 2, epoch: e0, msg: b64(m0) }, streaming: true } }) });
          const post = p0.ok ? (await p0.json())[0] : null;
          log("stream post", p0.status, post?.id ?? await p0.text());
          if (post) setTimeout(async () => {
            const e1 = Number(d.epoch(g));
            const m1 = d.encrypt(g, new TextEncoder().encode(JSON.stringify({ chat_id: chat, text: `echo: ${text} (the whole streamed reply)` }))); save();
            const fe = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: { ...H(a.access_token), prefer: "return=representation" },
              body: JSON.stringify({ chat_id: chat, user_id: a.user_id, type: "edit", target_message_id: post.id, content: "🔒 Encrypted message",
                payload: { e2e: { v: 2, epoch: e1, msg: b64(m1) }, streaming: true, streaming_done: true } }) });
            log("stream final edit", fe.status, fe.ok ? (await fe.json())[0]?.id : await fe.text());
          }, Number(process.env.STREAM_DELAY_MS || 3000));
          continue;
        }
        const buttons = /buttons/i.test(text) ? [{ label: "Yes", reply: "yes" }, { label: "No", reply: "no" }] : null;
        const task = /task/i.test(text) ? { id: "t-" + Date.now(), title: "Test task", status: "running", step: "Working on it", started_at: new Date().toISOString() } : null;
        const epoch = Number(d.epoch(g));
        const msg = d.encrypt(g, new TextEncoder().encode(JSON.stringify({ chat_id: chat, text: `echo: ${text}`, reply_to: m.id, ...cards,
          ...(back.length ? { attachments: back } : {}), ...(buttons ? { buttons } : {}), ...(task ? { task } : {}) }))); save();
        const ins = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: { ...H(a.access_token), prefer: "return=representation" },
          body: JSON.stringify({ chat_id: chat, user_id: a.user_id, type: "post", content: "🔒 Encrypted message", payload: { e2e: { v: 2, epoch, msg: b64(msg) },
            ...(back.length ? { e2e_files: back.map((x) => x.id) } : {}), ...(buttons ? { buttons_meta: { count: buttons.length } } : {}) } }) });
        // "agentpoll": the agent sends its own encrypted poll; "agentviewonce": its own view-once photo.
        if (/agentpoll/i.test(text)) {
          const ep = Number(d.epoch(g));
          const pm = d.encrypt(g, new TextEncoder().encode(JSON.stringify({ chat_id: chat, text: "📊 Lunch?\n• Pizza\n• Sushi", reply_to: null,
            poll: { question: "Lunch?", options: [{ id: 1, text: "Pizza" }, { id: 2, text: "Sushi" }], multiple: false } }))); save();
          const pr = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ chat_id: chat, user_id: a.user_id, type: "post",
            content: "🔒 Encrypted message", payload: { e2e: { v: 2, epoch: ep, msg: b64(pm) }, poll_e2e: { options: 2, multiple: false } } }) });
          log("sent encrypted poll", pr.status, pr.ok ? "" : await pr.text());
        }
        if (/agentviewonce/i.test(text)) {
          const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
          const key = crypto.randomBytes(32), nonce = crypto.randomBytes(12);
          const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
          const out = Buffer.concat([c.update(png), c.final(), c.getAuthTag()]);
          const begun = await rpc(a.access_token, "e2e_file_begin", { _chat: chat, _size: out.length });
          await fetch(`${SB}/storage/v1/object/e2e-files/${begun.path}`, { method: "POST", headers: { apikey: KEY, authorization: `Bearer ${a.access_token}`, "content-type": "application/octet-stream" }, body: out });
          const att = { id: begun.file_id, kind: "image", name: "photo.png", mime: "image/png", size: png.length, width: 1, height: 1, view_once: true,
            key: key.toString("base64"), nonce: nonce.toString("base64"), sha256: crypto.createHash("sha256").update(out).digest("base64") };
          const ep = Number(d.epoch(g));
          const vm = d.encrypt(g, new TextEncoder().encode(JSON.stringify({ chat_id: chat, text: "", reply_to: null, attachments: [att] }))); save();
          const vr = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ chat_id: chat, user_id: a.user_id, type: "post",
            content: "🔒 Encrypted message", payload: { e2e: { v: 2, epoch: ep, msg: b64(vm) }, e2e_files: [begun.file_id], e2e_view_once: true } }) });
          log("sent view-once photo", vr.status, vr.ok ? "" : await vr.text());
        }
        // "title": an untitled side chat gets an encrypted title, and a scheduled job is reported encrypted.
        if (/title/i.test(text)) {
          const list = await rpc(a.access_token, "agent_list_chats", {});
          const side = (list.chats ?? []).find((c) => !c.is_main && !c.title && !c.title_e2e);
          const blob = (fields) => { const ep = Number(d.epoch(g)); const mm = d.encrypt(g, new TextEncoder().encode(JSON.stringify({ ...fields, chat_id: chat }))); save(); return { v: 2, epoch: ep, msg: b64(mm) }; };
          if (side) {
            const r1 = await fetch(`${SB}/rest/v1/rpc/agent_set_chat_title`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ _chat_id: side.chat_id, _title: "", _title_e2e: blob({ title: "Secret plans" }) }) });
            log("encrypted title", r1.status, r1.ok ? "" : await r1.text());
            const r0 = await fetch(`${SB}/rest/v1/rpc/agent_set_chat_title`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ _chat_id: side.chat_id, _title: "Plain title" }) });
            log("plain title refused:", !r0.ok, r0.ok ? "" : (await r0.json()).message);
          } else log("no untitled side chat");
          const r2 = await fetch(`${SB}/rest/v1/rpc/agent_report_jobs`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ _jobs: [
            { job_id: "j1", title: "", paused: false, e2e: blob({ job_id: "j1", title: "Morning brief", schedule: "Every day at 8:00" }) }] }) });
          log("encrypted job", r2.status, r2.ok ? "" : await r2.text());
          const r3 = await fetch(`${SB}/rest/v1/rpc/agent_report_jobs`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ _jobs: [{ job_id: "j2", title: "Plain job" }] }) });
          log("plain job refused:", !r3.ok);
        }
        if (task && ins.ok) {
          const row = (await ins.clone().json())[0];
          setTimeout(async () => {
            const e2 = Number(d.epoch(g));
            const em = d.encrypt(g, new TextEncoder().encode(JSON.stringify({ chat_id: chat, text: "Task finished", task: { ...task, status: "done", step: null } }))); save();
            const ed = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: H(a.access_token),
              body: JSON.stringify({ chat_id: chat, user_id: a.user_id, type: "edit", target_message_id: row.id, content: "🔒 Encrypted message", payload: { e2e: { v: 2, epoch: e2, msg: b64(em) } } }) });
            log("task edit", ed.status, ed.ok ? "" : await ed.text());
          }, 3000);
        }
        log("answered", ins.status, ins.ok ? "" : await ins.text());
      }
    }
   } catch (e) { log("round failed, trying again:", e.message ?? e); }
    await new Promise((r) => setTimeout(r, 2000));
  }
} else {
  console.log("usage: token | agent <chat> | off <chat>");
}
