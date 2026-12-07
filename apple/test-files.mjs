// Server check for encrypted files (0151) with the calltest_a / Side Test pair: upload, send,
// read back as the agent, and the refusals. Turns e2e on for the test chat and off again.
import fs from "node:fs"; import os from "node:os"; import crypto from "node:crypto";
const HOME = os.homedir();
const env = Object.fromEntries(fs.readFileSync(`${HOME}/Desktop/bcb-web/.env`, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")]; }));
const SB = env.VITE_SUPABASE_URL, KEY = env.VITE_SUPABASE_PUBLISHABLE_KEY;
const creds = JSON.parse(fs.readFileSync(`${HOME}/Desktop/.bcb-calltest.json`, "utf8"));
const CHAT = "ef3dbf31-f90f-6fa5-0e21-eebb502eeab3";
const H = (t, x = {}) => ({ apikey: KEY, authorization: `Bearer ${t}`, "content-type": "application/json", ...x });
const owner = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: KEY, "content-type": "application/json" }, body: JSON.stringify({ email: creds.a.email, password: creds.a.password }) })).json();
const a = JSON.parse(fs.readFileSync(`${HOME}/Desktop/.bcb-sidetest-agent.json`, "utf8"));
const ag = await (await fetch(`${SB}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: { apikey: KEY, "content-type": "application/json" }, body: JSON.stringify({ refresh_token: a.refresh_token }) })).json();
a.refresh_token = ag.refresh_token; fs.writeFileSync(`${HOME}/Desktop/.bcb-sidetest-agent.json`, JSON.stringify(a));
const rpc = async (t, fn, args) => { const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: H(t), body: JSON.stringify(args) }); const x = await r.text(); return { ok: r.ok, j: (() => { try { return JSON.parse(x); } catch { return x; } })() }; };
const post = async (t, uid, payload) => { const r = await fetch(`${SB}/rest/v1/messages`, { method: "POST", headers: H(t, { prefer: "return=representation" }), body: JSON.stringify({ chat_id: CHAT, user_id: uid, type: "post", content: "x", payload }) }); return { ok: r.ok, j: await r.json() }; };
const check = (name, cond, extra = "") => console.log(cond ? "PASS" : "FAIL", name, extra);
const fake = { v: 2, epoch: 0, msg: Buffer.from("not really mls").toString("base64") };

console.log("on:", (await rpc(owner.access_token, "set_agent_e2e", { _chat: CHAT, _on: true })).j);
const key = crypto.randomBytes(32), nonce = crypto.randomBytes(12);
const c = crypto.createCipheriv("aes-256-gcm", key, nonce); const enc = Buffer.concat([c.update(Buffer.from("hello file")), c.final(), c.getAuthTag()]);
const b = await rpc(owner.access_token, "e2e_file_begin", { _chat: CHAT, _size: enc.length });
check("begin", b.ok && b.j.file_id, JSON.stringify(b.j).slice(0, 120));
const up = await fetch(`${SB}/storage/v1/object/e2e-files/${b.j.path}`, { method: "POST", headers: { apikey: KEY, authorization: `Bearer ${owner.access_token}`, "content-type": "application/octet-stream" }, body: enc });
check("upload", up.ok, up.ok ? "" : await up.text());
const up2 = await fetch(`${SB}/storage/v1/object/e2e-files/${b.j.path}`, { method: "POST", headers: { apikey: KEY, authorization: `Bearer ${ag.access_token}`, "content-type": "application/octet-stream" }, body: enc });
check("agent can't overwrite owner's upload", !up2.ok);
const p1 = await post(owner.access_token, owner.user.id, { e2e: fake, e2e_files: [b.j.file_id.toUpperCase()] });
check("send with file", p1.ok, p1.ok ? JSON.stringify(p1.j[0].payload.e2e_files) : JSON.stringify(p1.j));
const p2 = await post(owner.access_token, owner.user.id, { e2e: fake, e2e_files: [b.j.file_id] });
check("same file twice refused", !p2.ok, p2.j.message ?? "");
const p3 = await post(owner.access_token, owner.user.id, { e2e_files: [b.j.file_id] });
check("files without e2e refused", !p3.ok, p3.j.message ?? "");
const s = await fetch(`${SB}/storage/v1/object/sign/e2e-files/${b.j.path}`, { method: "POST", headers: H(ag.access_token), body: JSON.stringify({ expiresIn: 600 }) });
const sj = await s.json();
check("agent gets a signed link", s.ok && sj.signedURL, JSON.stringify(sj).slice(0, 80));
if (sj.signedURL) {
  const got = Buffer.from(await (await fetch(`${SB}/storage/v1${sj.signedURL}`)).arrayBuffer());
  const d = crypto.createDecipheriv("aes-256-gcm", key, nonce); d.setAuthTag(got.subarray(-16));
  check("agent decrypts it", Buffer.concat([d.update(got.subarray(0, -16)), d.final()]).toString() === "hello file");
}
const b2 = await rpc(ag.access_token, "e2e_file_begin", { _chat: CHAT, _size: 100 });
check("agent can begin too", b2.ok);
const p4 = await post(ag.access_token, ag.user.id, { e2e: fake, e2e_files: [b2.j.file_id] });
check("not uploaded yet refused", !p4.ok, p4.j.message ?? "");
console.log("off:", (await rpc(owner.access_token, "set_agent_e2e", { _chat: CHAT, _on: false })).j);
const b3 = await rpc(owner.access_token, "e2e_file_begin", { _chat: CHAT, _size: 100 });
check("begin refused when off", !b3.ok, b3.j.message ?? "");
