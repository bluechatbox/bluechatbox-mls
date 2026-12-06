// Node worker (web, OpenClaw, Pi side): the wasm-bindgen build. JSON lines in, JSON lines out.
import { createInterface } from "node:readline";
import { Device } from "./out/node/bcb_mls.js";
const H = (s) => Uint8Array.from(Buffer.from(s, "hex"));
const hx = (b) => (b == null ? null : Buffer.from(b).toString("hex"));
let dev = null;
for await (const line of createInterface({ input: process.stdin })) {
  const { op, a = {} } = JSON.parse(line);
  let r;
  try {
    if (op === "new") { dev = new Device(H(a.identity)); r = {}; }
    else if (op === "key_package") r = { kp: hx(dev.keyPackage()) };
    else if (op === "create_group") { dev.createGroup(H(a.group)); r = {}; }
    else if (op === "add") { const c = dev.addMember(H(a.group), H(a.kp)); r = { commit: hx(c.commit), welcome: hx(c.welcome) }; }
    else if (op === "remove") { const c = dev.removeMember(H(a.group), H(a.identity)); r = { commit: hx(c.commit) }; }
    else if (op === "apply") { dev.applyPendingCommit(H(a.group)); r = {}; }
    else if (op === "clear") { dev.clearPendingCommit(H(a.group)); r = {}; }
    else if (op === "join") r = { group: hx(dev.join(H(a.welcome))) };
    else if (op === "encrypt") r = { msg: hx(dev.encrypt(H(a.group), H(a.text))) };
    else if (op === "process") { const x = dev.process(H(a.group), H(a.msg)); r = { kind: x.kind, text: hx(x.plaintext), epoch: Number(x.epoch) }; }
    else if (op === "epoch") r = { epoch: Number(dev.epoch(H(a.group))) };
    else r = { error: "unknown op" };
  } catch (e) { r = { error: String(e?.message ?? e) }; }
  process.stdout.write(JSON.stringify(r) + "\n");
}
