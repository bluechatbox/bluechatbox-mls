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
const AF = `${HOME}/Desktop/.bcb-sidetest-agent.json`;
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
if (cmd === "token") {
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
} else if (cmd === "agent") {
  let a = await agent();
  let st = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { device: crypto.randomUUID(), snapshot: null };
  let d = st.snapshot ? Device.restore(unb64(st.snapshot)) : new Device(new TextEncoder().encode(`${a.user_id}/${st.device}`));
  const save = () => { st.snapshot = b64(d.export()); fs.writeFileSync(STATE, JSON.stringify(st)); };
  const pkgs = Array.from({ length: 5 }, () => b64(d.keyPackage()));
  log("published", await rpc(a.access_token, "mls_publish_key_packages", { _device: st.device, _platform: "other", _label: "test-agent.mjs", _packages: pkgs, _last_resort: b64(d.keyPackage()) }));
  save();
  const g = new TextEncoder().encode(chat);
  const seen = new Set();
  const until = Date.now() + 10 * 60_000;
  while (Date.now() < until) {
    if (Date.now() % 600_000 < 3000) a = await agent();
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
      const r = await fetch(`${SB}/rest/v1/messages?select=id,user_id,seq,content,payload&chat_id=eq.${chat}&type=eq.post&order=seq.desc&limit=10`, { headers: H(a.access_token) });
      const rows = (await r.json()).reverse();
      for (const m of rows) {
        if (seen.has(m.id) || m.user_id === a.user_id || !m.payload?.e2e) { seen.add(m.id); continue; }
        seen.add(m.id);
        let text, atts = [];
        try {
          const got = d.process(g, unb64(m.payload.e2e.msg)); save();
          const body = JSON.parse(new TextDecoder().decode(got.plaintext));
          text = body.text; atts = (body.attachments ?? []).filter((x) => (m.payload.e2e_files ?? []).includes(x.id));
        } catch (e) { log("can't read", m.id, e.message ?? e); continue; }
        log("owner said:", JSON.stringify(text), "| files:", atts.length, "| server stored:", JSON.stringify(m.content));
        // Files: download, check, decrypt; send each back re-encrypted with a new key.
        const back = [];
        for (const x of atts) {
          const s = await (await fetch(`${SB}/storage/v1/object/sign/e2e-files/${chat}/${x.id}`, { method: "POST", headers: H(a.access_token), body: JSON.stringify({ expiresIn: 600 }) })).json();
          const enc = Buffer.from(await (await fetch(`${SB}/storage/v1${s.signedURL}`)).arrayBuffer());
          if (crypto.createHash("sha256").update(enc).digest("base64") !== x.sha256) { log("file checksum wrong", x.id); continue; }
          const dc = crypto.createDecipheriv("aes-256-gcm", Buffer.from(x.key, "base64"), Buffer.from(x.nonce, "base64"));
          dc.setAuthTag(enc.subarray(-16));
          const plain = Buffer.concat([dc.update(enc.subarray(0, -16)), dc.final()]);
          log("got file", x.kind, x.name, plain.length, "bytes", x.width ?? "", x.height ?? "");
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
        const buttons = /buttons/i.test(text) ? [{ label: "Yes", reply: "yes" }, { label: "No", reply: "no" }] : null;
        const task = /task/i.test(text) ? { id: "t-" + Date.now(), title: "Test task", status: "running", step: "Working on it", started_at: new Date().toISOString() } : null;
        const epoch = Number(d.epoch(g));
        const msg = d.encrypt(g, new TextEncoder().encode(JSON.stringify({ chat_id: chat, text: `echo: ${text}`, reply_to: m.id,
          ...(back.length ? { attachments: back } : {}), ...(buttons ? { buttons } : {}), ...(task ? { task } : {}) }))); save();
        const ins = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: { ...H(a.access_token), prefer: "return=representation" },
          body: JSON.stringify({ chat_id: chat, user_id: a.user_id, type: "post", content: "🔒 Encrypted message", payload: { e2e: { v: 2, epoch, msg: b64(msg) },
            ...(back.length ? { e2e_files: back.map((x) => x.id) } : {}), ...(buttons ? { buttons_meta: { count: buttons.length } } : {}) } }) });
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
    await new Promise((r) => setTimeout(r, 2000));
  }
} else {
  console.log("usage: token | agent <chat> | off <chat>");
}
