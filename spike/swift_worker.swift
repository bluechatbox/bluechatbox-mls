// Swift worker (iPhone/Mac side): the UniFFI Swift bindings, built for macOS. JSON lines in, JSON lines out.
import Foundation

func H(_ s: String) -> Data {
    var d = Data(); var i = s.startIndex
    while i < s.endIndex { let j = s.index(i, offsetBy: 2); d.append(UInt8(s[i..<j], radix: 16)!); i = j }
    return d
}
func hx(_ d: Data?) -> Any { guard let d else { return NSNull() }; return d.map { String(format: "%02x", $0) }.joined() }

var dev: Device?
while let line = readLine() {
    let cmd = try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
    let op = cmd["op"] as! String; let a = cmd["a"] as? [String: String] ?? [:]
    var r: [String: Any] = [:]
    do {
        switch op {
        case "new": dev = try Device(identity: H(a["identity"]!))
        case "key_package": r["kp"] = hx(try dev!.keyPackage())
        case "create_group": try dev!.createGroup(groupId: H(a["group"]!))
        case "add": let c = try dev!.addMember(groupId: H(a["group"]!), keyPackage: H(a["kp"]!)); r["commit"] = hx(c.commit); r["welcome"] = hx(c.welcome)
        case "remove": let c = try dev!.removeMember(groupId: H(a["group"]!), identity: H(a["identity"]!)); r["commit"] = hx(c.commit)
        case "apply": try dev!.applyPendingCommit(groupId: H(a["group"]!))
        case "clear": try dev!.clearPendingCommit(groupId: H(a["group"]!))
        case "join": r["group"] = hx(try dev!.join(welcome: H(a["welcome"]!)))
        case "encrypt": r["msg"] = hx(try dev!.encrypt(groupId: H(a["group"]!), plaintext: H(a["text"]!)))
        case "process": let x = try dev!.process(groupId: H(a["group"]!), message: H(a["msg"]!)); r["kind"] = x.kind; r["text"] = hx(x.plaintext); r["epoch"] = x.epoch
        case "epoch": r["epoch"] = try dev!.epoch(groupId: H(a["group"]!))
        default: r["error"] = "unknown op"
        }
    } catch { r["error"] = "\(error)" }
    print(String(data: try! JSONSerialization.data(withJSONObject: r), encoding: .utf8)!)
    fflush(stdout)
}
