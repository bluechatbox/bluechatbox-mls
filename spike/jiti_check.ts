// Loaded the way Pi extensions and OpenClaw plugins are: through jiti, from TypeScript.
import { Device } from "./out/node/bcb_mls.js";
const a = new Device(new TextEncoder().encode("agent/openclaw"));
const b = new Device(new TextEncoder().encode("tony/web"));
const g = new TextEncoder().encode("chat");
a.createGroup(g);
const c = a.addMember(g, b.keyPackage()); a.applyPendingCommit(g); b.join(c.welcome!);
const m = a.encrypt(g, new TextEncoder().encode("hello through jiti"));
export const result = new TextDecoder().decode(b.process(g, m).plaintext!);
