// The wasm build keeps going after a restart: export, restore, keep talking.
import { Device } from "./out/node/bcb_mls.js";
const t = (s) => new TextEncoder().encode(s), s = (b) => new TextDecoder().decode(b);
const g = t("chat");
let web = new Device(t("tony/web")); const agent = new Device(t("agent/openclaw"));
web.createGroup(g); const c = web.addMember(g, agent.keyPackage()); web.applyPendingCommit(g); agent.join(c.welcome);
const saved = web.export(); web.free();
web = Device.restore(saved);
console.log("restored:", web.hasGroup(g), "saved bytes:", saved.length);
console.log("web reads:", s(web.process(g, agent.encrypt(g, t("sent while the tab was closed"))).plaintext));
console.log("agent reads:", s(agent.process(g, web.encrypt(g, t("hello again"))).plaintext));
