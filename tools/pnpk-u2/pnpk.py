"""PNPK u=2 synthetic receipt adapter. Only verify() consumes an exchange."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone, timedelta
from contextlib import closing, ExitStack

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from lxml import etree as ET

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parents[1]
NS = "urn:skygrid:pnpk:u2:1"
TAG = "{" + NS + "}"
PROFILE = dict(u="2", version="1", mode="controlled_pilot", sentinel="fail_closed",
               synthetic="true", executionAllowed="false")
ROLES = ("sender", "receiver")
SERVICE = "SKYGRID Emergency Data On-Ramp"
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
MAX_JSON, MAX_XML = 65536, 100000


class Reject(ValueError):
    pass


def require(ok, code):
    if not ok:
        raise Reject(code)


def read(path, limit=MAX_JSON):
    with Path(path).open("rb") as f:
        data = f.read(limit + 1)
    require(0 < len(data) <= limit, "INPUT_SIZE")
    return data


def write(path, data):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as f:
        f.write(data)


def object_pairs(pairs):
    result = {}
    for k, v in pairs:
        require(k not in result, "DUPLICATE_JSON_KEY")
        result[k] = v
    return result


def bad_number(_):
    raise Reject("JSON_NUMBER")


def integer(s):
    require(len(s) <= 17 and s != "-0" and abs(int(s)) <= 2**53-1, "JSON_NUMBER")
    return int(s)


def parse_json(raw):
    require(isinstance(raw, bytes) and 0 < len(raw) <= MAX_JSON, "JSON_SIZE")
    try:
        obj = json.loads(raw.decode("utf-8"), object_pairs_hook=object_pairs,
                         parse_float=bad_number, parse_int=integer, parse_constant=bad_number)
        require(type(obj) is dict, "JSON_OBJECT")
        json.dumps(obj, ensure_ascii=False).encode("utf-8")  # reject unpaired surrogates
        return obj
    except (UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        raise Reject("INVALID_JSON") from exc


def compact(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=True, separators=(",", ":"),
                      allow_nan=False).encode("ascii")


def pretty(obj):
    return (json.dumps(obj, indent=2) + "\n").encode()


def digest(b):
    return "sha256:" + hashlib.sha256(b).hexdigest()


def encode(b):
    return base64.b64encode(b).decode("ascii")


def decode(s, size=None):
    try:
        raw = base64.b64decode(s, validate=True)
        require(encode(raw) == s and (size is None or len(raw) == size), "BASE64")
        return raw
    except (ValueError, TypeError) as exc:
        raise Reject("BASE64") from exc


def clock():
    return time.time_ns() // 1_000_000


def iso(ms):
    return (EPOCH + timedelta(milliseconds=ms)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def stamp(s):
    try:
        t = datetime.fromisoformat(s)
        ms = (t - EPOCH) // timedelta(milliseconds=1)
        require(iso(ms) == s, "TIMESTAMP")
        return ms
    except (ValueError, TypeError, OverflowError) as exc:
        raise Reject("TIMESTAMP") from exc


class NoResources(ET.Resolver):
    def resolve(self, url, public_id, context):
        raise Reject("EXTERNAL_RESOURCE")


def parser():
    p = ET.XMLParser(resolve_entities=False, load_dtd=False, no_network=True,
                     dtd_validation=False, attribute_defaults=False, recover=False,
                     huge_tree=False, collect_ids=False, decompress=False)
    p.resolvers.add(NoResources())
    return p


# The local, self-contained schema is the sole source of structural rules.
SCHEMA = ET.XMLSchema(ET.fromstring(read(ROOT / "pnpk-u2.xsd"), parser()))


def unpack(raw):
    require(isinstance(raw, bytes) and 0 < len(raw) <= MAX_XML, "XML_SIZE")
    # Restricted wire format has only ASCII attributes and base64 content.
    # Stop declarations, DTDs, references, comments, CDATA and PIs before libxml2.
    body = raw.removeprefix(b'<?xml version="1.0" encoding="UTF-8"?>')
    require(body.isascii() and not any(x in body for x in (b"\0", b"<!", b"<?", b"&")),
            "XML_FORBIDDEN")
    try:
        root = ET.fromstring(body, parser())
        for node in root.iter():
            require(node.nsmap == {None: NS} and all("{" not in k for k in node.attrib),
                    "XML_NAMESPACE")
        SCHEMA.assertValid(root)
    except (ET.XMLSyntaxError, ET.DocumentInvalid) as exc:
        raise Reject("XML_SCHEMA") from exc
    require(dict(root.attrib) == PROFILE, "PROFILE")
    exchange, payload, sender, receiver = root
    require(not exchange.text, "XML_CONTENT")
    return (dict(exchange.attrib), decode(payload.text),
            [dict(node.attrib, signature=node.text) for node in (sender, receiver)])


def assemble(exchange, raw, sender_ack, receiver_ack):
    """Package detached acknowledgements. This does no trust or replay validation."""
    root = ET.Element(TAG+"Receipt", PROFILE, nsmap={None: NS})
    ET.SubElement(root, TAG+"Exchange", exchange)
    ET.SubElement(root, TAG+"OriginalJSON").text = encode(raw)
    for name, ack in zip(("SenderAck", "ReceiverAck"), (sender_ack, receiver_ack)):
        attrs = dict(ack)
        signature = attrs.pop("signature")
        ET.SubElement(root, TAG+name, attrs).text = signature
    xml = ET.tostring(root, encoding="UTF-8", pretty_print=True)
    unpack(xml)
    return xml


def node(script, args=(), payload=b"", runtime=None):
    # No inherited NODE_OPTIONS, provider settings, wallet credentials or shell.
    env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "WINDIR") if k in os.environ}
    cmd = ["node", "--permission", "--allow-fs-read="+str(ROOT/"bridge.mjs"),
           "--allow-fs-read="+str(REPO/"scripts"), "--allow-fs-read="+str(REPO/"lib"),
           "--allow-fs-read="+str(REPO/"package.json")]
    if runtime:
        env["PNPK_PATH"] = str(runtime)
        cmd.append("--allow-fs-read="+str(runtime))
    result = subprocess.run([*cmd, str(ROOT/script), *args], input=payload, cwd=ROOT, env=env,
                            capture_output=True, timeout=10, check=False)
    require(result.returncode == 0, "RUNTIME_POLICY" if runtime else "JSON_PREFLIGHT")
    return result.stdout


def context(directory):
    """Load operator inputs from a trusted local directory, never from an XML path."""
    d = Path(directory)
    return {k: read(d / name) for k, name in (
        ("trust", "trust.json"), ("transaction", "transaction.json"),
        ("policy", "policy.json"), ("runtime", "runtime.pnpk"))}


def identities(ctx):
    pins = parse_json(ctx["trust"])
    require(set(pins) == set(ROLES), "TRUST")
    for who in pins.values():
        require(type(who) is dict and set(who) == {"id", "publicKey"}
                and type(who["id"]) is str and re.fullmatch("[a-z][a-z0-9._-]{0,63}", who["id"]),
                "TRUST")
    keys = {role: decode(pins[role]["publicKey"], 32) for role in ROLES}
    require(pins["sender"]["id"] != pins["receiver"]["id"], "SAME_PARTY")
    require(keys["sender"] != keys["receiver"], "SAME_KEY")
    return pins, keys


def check_json(raw, ctx, now):
    r = parse_json(raw)
    t, p, runtime = (parse_json(ctx[k]) for k in ("transaction", "policy", "runtime"))
    require(runtime.get("synthetic") is True and runtime.get("service") == SERVICE, "RUNTIME_POLICY")
    require(r.get("schema") == "pnpk.transaction-preflight.v1"
            and r.get("service") == SERVICE and r.get("mode") == PROFILE["mode"]
            and r.get("sentinel") == PROFILE["sentinel"]
            and r.get("decision") == "PREFLIGHT_PASSED" and r.get("failures") == []
            and all(r.get(k) is False for k in ("execution_allowed", "wallet_signing_allowed",
                                               "transaction_broadcast_allowed")), "PREFLIGHT_BLOCKED")
    start, end = stamp(r.get("created_at")), stamp(r.get("expires_at"))
    ttl = p.get("receiptTtlSeconds")
    require(type(ttl) is int and 1 <= ttl <= 120 and 0 < end-start <= 1000*ttl, "TTL")
    require(start <= now < end, "OUTSIDE_WINDOW")
    block, sim = r.get("block"), r.get("simulation")
    require(type(block) is dict and all(type(block.get(k)) is str for k in ("hash","number","timestamp"))
            and re.fullmatch("0x[0-9a-f]{64}", block["hash"])
            and all(re.fullmatch("0x(0|[1-9a-f][0-9a-f]{0,63})", block[k]) for k in ("number","timestamp"))
            and type(p.get("maxBlockAgeSeconds")) is int
            and 0 <= start - int(block["timestamp"], 16)*1000 <= p["maxBlockAgeSeconds"]*1000
            and type(sim) is dict and sim.get("method") == "eth_simulateV1"
            and sim.get("validation") is False and sim.get("state_overrides") is False
            and type(r.get("observed")) is dict and type(r.get("intent")) is dict, "EVIDENCE")
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp) / "runtime.pnpk"
        write(path, ctx["runtime"])
        node(REPO/"scripts"/"validate-pnpk.mjs", runtime=path)
    node("bridge.mjs", ["verify"], compact(dict(receipt=r, transaction=t, policy=p, time=now)))
    return r


def prepare(raw, ctx, exchange_id, now=None):
    """Each party computes this independently from its approved local inputs."""
    require(isinstance(exchange_id, str) and re.fullmatch("[0-9a-f]{32}", exchange_id), "ID")
    pins, keys = identities(ctx)
    r = check_json(raw, ctx, clock() if now is None else now)
    return dict(id=exchange_id, createdAt=r["created_at"], expiresAt=r["expires_at"],
                sender=pins["sender"]["id"], receiver=pins["receiver"]["id"],
                senderKey=digest(keys["sender"]), receiverKey=digest(keys["receiver"]),
                transactionHash=r["transaction_hash"], policyHash=r["policy_hash"],
                runtimeHash=digest(ctx["runtime"]), receiptHash=r["receipt_hash"], jsonHash=digest(raw))


def exchange_hash(exchange):
    return digest(compact(dict(domain=NS, profile=PROFILE, exchange=exchange)))


def message(role, attrs):
    return compact(dict(domain=NS+"/ack", role=role, acknowledgement=attrs))


def acknowledge(role, key, raw, ctx, exchange_id, now=None):
    """Only the chosen party's disposable Ed25519 key is needed for this step."""
    require(role in ROLES and isinstance(key, Ed25519PrivateKey), "ROLE_KEY")
    exchange = prepare(raw, ctx, exchange_id, now)
    require(digest(key.public_key().public_bytes_raw()) == exchange[role+"Key"], "ROLE_KEY")
    at = clock() if now is None else now
    require(stamp(exchange["createdAt"]) <= at < stamp(exchange["expiresAt"]), "OUTSIDE_WINDOW")
    attrs = dict(party=exchange[role], exchangeHash=exchange_hash(exchange),
                 at=iso(at), decision="ACK", algorithm="Ed25519")
    return dict(attrs, signature=encode(key.sign(message(role, attrs))))


def init_ledger(path):
    # Exclusive creation: a verify typo or missing ledger cannot silently reset history.
    path = Path(path)
    write(path, b"")
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE consumed (exchange_id TEXT PRIMARY KEY NOT NULL, "
                   "receipt_hash TEXT UNIQUE NOT NULL, exchange_hash TEXT NOT NULL, "
                   "accepted_ms INTEGER NOT NULL)")
        db.execute("PRAGMA user_version=1")


def consume(path, exchange, latest_ack, now):
    path = Path(path)
    require(path.is_file() and not path.is_symlink(), "LEDGER_UNAVAILABLE")
    try:
        with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=rw", uri=True, timeout=4)) as db, db:
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA synchronous=FULL")
            db.execute("BEGIN IMMEDIATE")
            require(db.execute("PRAGMA user_version").fetchone() == (1,), "LEDGER_UNAVAILABLE")
            current = clock() if now is None else now
            require(latest_ack <= current < stamp(exchange["expiresAt"]), "OUTSIDE_WINDOW")
            db.execute("INSERT INTO consumed VALUES (?,?,?,?)",
                       (exchange["id"], exchange["receiptHash"], exchange_hash(exchange), current))
    except sqlite3.IntegrityError as exc:
        raise Reject("REPLAY") from exc
    except sqlite3.Error as exc:
        raise Reject("LEDGER_UNAVAILABLE") from exc


def verify(xml, ctx, ledger, *, _test_ms=None):
    """Returns original JSON bytes only after both signatures and a durable first use."""
    current = clock() if _test_ms is None else _test_ms
    exchange, raw, acks = unpack(xml)
    require(exchange["sender"] != exchange["receiver"], "SAME_PARTY")
    require(exchange["senderKey"] != exchange["receiverKey"], "SAME_KEY")
    require(exchange == prepare(raw, ctx, exchange["id"], current), "BINDING")
    _, keys = identities(ctx)
    latest = stamp(exchange["createdAt"])
    for role, ack in zip(ROLES, acks):
        signature = decode(ack.pop("signature"), 64)
        require(ack["party"] == exchange[role] and ack["exchangeHash"] == exchange_hash(exchange),
                "ACK_BINDING")
        at = stamp(ack["at"])
        require(stamp(exchange["createdAt"]) <= at <= current, "ACK_TIME")
        latest = max(latest, at)
        try:
            Ed25519PublicKey.from_public_bytes(keys[role]).verify(signature, message(role, ack))
        except InvalidSignature as exc:
            raise Reject("BAD_SIGNATURE") from exc
    consume(ledger, exchange, latest, _test_ms)
    return raw


def fixture_context():
    # Synthetic chain and participants. Private keys never leave this process.
    keys = {role: Ed25519PrivateKey.generate() for role in ROLES}
    pins = {role: dict(id="lab."+role, publicKey=encode(key.public_key().public_bytes_raw()))
            for role, key in keys.items()}
    return dict(fixture_inputs(), trust=pretty(pins)), keys


def fixture_inputs():
    tx = dict(chainId="0x7a69", **{"from": "0x"+"1"*40}, to="0x"+"2"*40,
              value="0x5", data="0x", gas="0x5208")
    policy = dict(chainId=tx["chainId"], maxNativeValueWei="100", recipients=[tx["to"]],
                  spenders=[], tokens={}, receiptTtlSeconds=120, maxBlockAgeSeconds=120)
    return dict(transaction=pretty(tx), policy=pretty(policy),
                runtime=read(ROOT/"fixtures"/"runtime.pnpk"))


def fixture_json(ctx, now):
    return node("bridge.mjs", ["fixture"], compact(dict(transaction=parse_json(ctx["transaction"]),
                policy=parse_json(ctx["policy"]), time=now)))


def demo(directory, *, _test_ms=None, examples=False):
    d = Path(directory)
    d.mkdir(mode=0o700, exist_ok=False)
    ctx = fixture_inputs()
    for name, data in ctx.items():
        write(d/(name+".pnpk" if name == "runtime" else name+".json"), data)
    eid = secrets.token_hex(16)
    with ExitStack() as stack:
        children = {}
        for role in ROLES:
            child = subprocess.Popen([sys.executable, "-B", str(ROOT/"lab_party.py"), role, str(d)],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            stack.enter_context(child)
            stack.callback(child.kill)
            children[role] = child
        pins = {role: parse_json(child.stdout.readline(1024)) for role, child in children.items()}
        ctx["trust"] = pretty(pins)
        identities(ctx)
        write(d/"trust.json", ctx["trust"])
        raw = fixture_json(ctx, clock() if _test_ms is None else _test_ms)
        write(d/"receipt.json", raw)
        for child in children.values():
            child.stdin.write(compact(dict(id=eid, test_ms=_test_ms))+b"\n")
            child.stdin.flush()
        exchange = prepare(raw, ctx, eid, _test_ms)
        acks = []
        for child in children.values():
            child.wait(timeout=30)
            require(child.returncode == 0, "SIGNER_FAILED")
            acks.append(parse_json(child.stdout.readline(2048)))
    xml = assemble(exchange, raw, *acks)
    write(d/"receipt.xml", xml)
    for role, ack in zip(ROLES, acks):
        write(d/(role+"-ack.json"), pretty(ack))
    write(d/"exchange.json", pretty(exchange))
    if examples:
        tree = ET.fromstring(xml, parser())
        tree.remove(tree[-1])
        write(d/"missing-receiver.xml", ET.tostring(tree, pretty_print=True))
        acks[1]["signature"] = encode(bytes(64))
        write(d/"tampered.xml", assemble(exchange, raw, *acks))
    else:
        init_ledger(d/"seen.sqlite3")


def main():
    cli = argparse.ArgumentParser(description="Offline synthetic PNPK u=2. Evidence only.")
    sub = cli.add_subparsers(dest="cmd", required=True)
    sub.add_parser("demo", help="create fresh disposable test files").add_argument("directory")
    sub.add_parser("init", help="create a new local replay ledger").add_argument("ledger")
    pack = sub.add_parser("pack", help="assemble JSON and two detached ACKs, without consuming")
    pack.add_argument("directory")
    pack.add_argument("output")
    v = sub.add_parser("verify", help="validate and consume one receipt")
    v.add_argument("xml")
    v.add_argument("--context", required=True, help="trusted local fixture directory")
    v.add_argument("--ledger", required=True, help="persistent local SQLite file")
    v.add_argument("--extract", help="new output path for exact original JSON on success")
    a = cli.parse_args()
    outcome = dict(synthetic=True, execution_allowed=False, wallet_signing_allowed=False,
                   transaction_broadcast_allowed=False)
    try:
        if a.cmd == "demo":
            demo(a.directory)
            outcome.update(status="DEMO_READY")
        elif a.cmd == "pack":
            d = Path(a.directory)
            attrs, sender, receiver = (parse_json(read(d/(name+".json")))
                                       for name in ("exchange", "sender-ack", "receiver-ack"))
            raw = read(d/"receipt.json")
            write(a.output, assemble(attrs, raw, sender, receiver))
            outcome.update(status="PACKAGED_UNVERIFIED")
        elif a.cmd == "init":
            init_ledger(a.ledger)
            outcome.update(status="LEDGER_READY")
        else:
            xml = read(a.xml, MAX_XML)
            ctx = context(a.context)
            if a.extract:
                require(not os.path.lexists(a.extract), "OUTPUT_EXISTS")
            raw = verify(xml, ctx, a.ledger)
            outcome.update(status="VERIFIED_ONCE", consumed=True,
                           exchange_id=unpack(xml)[0]["id"], receipt_hash=parse_json(raw)["receipt_hash"])
            if a.extract:
                try:
                    write(a.extract, raw)
                except OSError:
                    outcome.update(status="VERIFIED_EXPORT_FAILED")
                    print(json.dumps(outcome))
                    return 1
    except Reject as exc:
        print(json.dumps(dict(outcome, status="REJECTED", reason=str(exc))))
        return 2
    except (OSError, sqlite3.Error, subprocess.SubprocessError, ValueError, RecursionError, KeyError, TypeError):
        print(json.dumps(dict(outcome, status="ERROR", reason="LOCAL_INPUT_OR_RUNTIME")))
        return 1
    print(json.dumps(outcome))
    return 0


if __name__ == "__main__":
    sys.exit(main())
