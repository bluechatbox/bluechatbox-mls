# Python worker (Hermes's side): the UniFFI bindings. JSON lines in, JSON lines out; bytes as hex.
import json, sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "out", "python"))
from bcb_mls import Device

dev = None
H = bytes.fromhex
def hx(b): return None if b is None else bytes(b).hex()

for line in sys.stdin:
    cmd = json.loads(line); op = cmd["op"]; a = cmd.get("a", {})
    try:
        if op == "new": dev = Device(H(a["identity"])); r = {}
        elif op == "key_package": r = {"kp": hx(dev.key_package())}
        elif op == "create_group": dev.create_group(H(a["group"])); r = {}
        elif op == "add": c = dev.add_member(H(a["group"]), H(a["kp"])); r = {"commit": hx(c.commit), "welcome": hx(c.welcome)}
        elif op == "remove": c = dev.remove_member(H(a["group"]), H(a["identity"])); r = {"commit": hx(c.commit)}
        elif op == "apply": dev.apply_pending_commit(H(a["group"])); r = {}
        elif op == "clear": dev.clear_pending_commit(H(a["group"])); r = {}
        elif op == "join": r = {"group": hx(dev.join(H(a["welcome"])))}
        elif op == "encrypt": r = {"msg": hx(dev.encrypt(H(a["group"]), H(a["text"])))}
        elif op == "process": x = dev.process(H(a["group"]), H(a["msg"])); r = {"kind": x.kind, "text": hx(x.plaintext), "epoch": x.epoch}
        elif op == "epoch": r = {"epoch": dev.epoch(H(a["group"]))}
        else: r = {"error": "unknown op"}
    except Exception as e:
        r = {"error": str(e)}
    print(json.dumps(r), flush=True)
