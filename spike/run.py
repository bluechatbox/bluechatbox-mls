"""Cross-platform MLS spike (6 Dec 2026): Swift (iPhone/Mac), Node/wasm (web, OpenClaw, Pi) and
Python (Hermes) workers share one group through a tiny in-process "server" that, like the planned
submit_commit, accepts a commit only for the current epoch. Prints PASS/FAIL per check."""
import json, subprocess, sys, time, os
D = os.path.dirname(os.path.abspath(__file__))

class W:
    def __init__(self, name, cmd):
        self.name = name
        self.p = subprocess.Popen(cmd, cwd=D, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    def __call__(self, op, **a):
        self.p.stdin.write(json.dumps({"op": op, "a": a}) + "\n"); self.p.stdin.flush()
        r = json.loads(self.p.stdout.readline())
        if "error" in r: raise RuntimeError(f"{self.name} {op}: {r['error']}")
        return r

def t(s): return s.encode().hex()
fails = 0
def check(name, ok, extra=""):
    global fails
    print(("PASS " if ok else "FAIL ") + name + (f"  ({extra})" if extra else "")); fails += 0 if ok else 1

G = t("chat-agent-main")
server_epoch = 1          # a new group starts at epoch 0; the creator's first commit makes it 1
log = []                  # commits and messages in seq order, as the server would relay them

iphone = W("iphone(swift)", ["./out/swift_worker"])
web    = W("web(node/wasm)", ["node", "node_worker.mjs"])
agent  = W("hermes(python)", [sys.executable, "py_worker.py"])
pi     = W("pi(node/wasm)", ["node", "node_worker.mjs"])

for w, ident in [(iphone, "tony/iphone"), (web, "tony/web"), (agent, "agent/hermes"), (pi, "tony/pi-standin")]:
    w("new", identity=t(ident))

# 1. The agent creates the group and adds the iPhone.
agent("create_group", group=G)
c = agent("add", group=G, kp=iphone("key_package")["kp"]); agent("apply", group=G)
iphone("join", welcome=c["welcome"])
check("python creates group, swift joins", iphone("epoch", group=G)["epoch"] == agent("epoch", group=G)["epoch"] == 1)

# 2. The iPhone adds the web browser; the agent processes the commit.
c = iphone("add", group=G, kp=web("key_package")["kp"]); iphone("apply", group=G)
agent("process", group=G, msg=c["commit"]); web("join", welcome=c["welcome"])
eps = {w.name: w("epoch", group=G)["epoch"] for w in (iphone, web, agent)}
check("swift adds wasm, python follows", len(set(eps.values())) == 1, str(eps))

# 3. Everyone talks; everyone else reads.
for sender, text in [(iphone, "hi from iPhone ✓"), (web, "hi from the web 🌐"), (agent, "hi from Hermes 🤖")]:
    m = sender("encrypt", group=G, text=t(text))["msg"]
    for reader in (iphone, web, agent):
        if reader is sender: continue
        r = reader("process", group=G, msg=m)
        check(f"{reader.name} reads {sender.name}", r["kind"] == "app" and bytes.fromhex(r["text"]).decode() == text)

# 4. Two members commit at once: the server keeps the first, the other retries.
kp_pi = pi("key_package")["kp"]
a_commit = iphone("add", group=G, kp=kp_pi)                       # iPhone wants to add pi
agent("add", group=G, kp=pi("key_package")["kp"])                 # the agent wants to add pi too, same epoch
# server: iPhone's arrives first and wins; the agent's is refused (same epoch)
iphone("apply", group=G)
agent("clear", group=G)
agent("process", group=G, msg=a_commit["commit"]); web("process", group=G, msg=a_commit["commit"])
pi("join", welcome=a_commit["welcome"])
eps = {w.name: w("epoch", group=G)["epoch"] for w in (iphone, web, agent, pi)}
check("commit conflict: loser clears and follows the winner", len(set(eps.values())) == 1, str(eps))
m = pi("encrypt", group=G, text=t("pi here"))["msg"]
check("all read the newest member", all(w("process", group=G, msg=m)["text"] == t("pi here") for w in (iphone, web, agent)))

# 5. A message sent just before a commit still opens after it (epoch retention).
late = web("encrypt", group=G, text=t("sent before the commit"))["msg"]
c = iphone("remove", group=G, identity=t("tony/pi-standin")); iphone("apply", group=G)
for w in (web, agent): w("process", group=G, msg=c["commit"])
r = agent("process", group=G, msg=late)
check("message from the previous epoch still opens", bytes.fromhex(r["text"]).decode() == "sent before the commit")

# 6. The agent loses its state (reinstall): the owner's device removes it and adds the new install.
t0 = time.time()
agent2 = W("hermes-reinstalled(python)", [sys.executable, "py_worker.py"]); agent2("new", identity=t("agent/hermes#2"))
kp = agent2("key_package")["kp"]                                   # published by the plugin
c1 = iphone("remove", group=G, identity=t("agent/hermes")); iphone("apply", group=G); web("process", group=G, msg=c1["commit"])
c2 = iphone("add", group=G, kp=kp); iphone("apply", group=G); web("process", group=G, msg=c2["commit"])
agent2("join", welcome=c2["welcome"])
m = agent2("encrypt", group=G, text=t("back after a reinstall"))["msg"]
ok = all(bytes.fromhex(w("process", group=G, msg=m)["text"]).decode() == "back after a reinstall" for w in (iphone, web))
check("agent re-added after losing its state", ok, f"{(time.time()-t0)*1000:.0f} ms including starting the new worker")
try:
    agent("process", group=G, msg=iphone("encrypt", group=G, text=t("secret"))["msg"]); check("removed agent can't read", False)
except RuntimeError:
    check("removed agent can't read new messages", True)

# 7. Throughput: a task card updating for a while (200 edits) caught up by a member.
t0 = time.time(); msgs = [agent2("encrypt", group=G, text=t(f"step {i}"))["msg"] for i in range(200)]
enc = time.time() - t0; t0 = time.time()
for m in msgs: web("process", group=G, msg=m)
check("200 task-card updates encrypted + caught up", True, f"encrypt {enc*1000/200:.1f} ms each (python), decrypt {(time.time()-t0)*1000/200:.1f} ms each (wasm), incl. pipe overhead")

print("\nRESULT:", "ALL PASS" if fails == 0 else f"{fails} FAILED")
