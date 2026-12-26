"""Synthetic, isolated tests. No service, device or blockchain client."""
import json
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
import pnpk as p

FIXED = p.ROOT / "samples" / "fixed"
START = p.stamp("2026-12-23T18:00:00.000Z")
NOW = START + 1000
END = START + 120000


class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ctx = p.context(FIXED)
        cls.xml = p.read(FIXED/"receipt.xml", p.MAX_XML)
        cls.ex, cls.raw, cls.acks = p.unpack(cls.xml)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.ledger = self.d/"seen.db"
        p.init_ledger(self.ledger)

    def check(self, xml=None, ctx=None, now=NOW):
        return p.verify(self.xml if xml is None else xml, ctx or self.ctx, self.ledger, _test_ms=now)

    def fail_code(self, code, *args, **kwargs):
        with self.assertRaisesRegex(p.Reject, "^"+code+"$"):
            self.check(*args, **kwargs)

    def change(self, i, **fields):
        acks = self.acks.copy()
        acks[i] = {**acks[i], **fields}
        return p.assemble(self.ex, self.raw, *acks)

    def changed_context(self, name, **fields):
        return {**self.ctx, name:p.pretty({**p.parse_json(self.ctx[name]), **fields})}

    def test_fixed_json_roundtrip_byte_exact(self):
        self.assertEqual(self.check(now=START), p.read(FIXED/"receipt.json"))
        self.assertEqual(self.raw, p.fixture_json(self.ctx, START))

    def test_detached_ack_json_reassembles(self):
        pieces = [p.parse_json(p.read(FIXED/(name+".json"))) for name in
                  ("exchange","sender-ack","receiver-ack")]
        self.assertEqual(p.assemble(pieces[0],self.raw,*pieces[1:]),self.xml)

    def test_missing_sender(self):
        tree = p.ET.fromstring(self.xml, p.parser())
        tree.remove(tree[2])
        self.fail_code("XML_SCHEMA", p.ET.tostring(tree))

    def test_missing_receiver(self):
        self.fail_code("XML_SCHEMA", p.read(FIXED/"missing-receiver.xml", p.MAX_XML))

    def test_duplicate_ack(self):
        self.fail_code("XML_SCHEMA", self.xml.replace(b"ReceiverAck", b"SenderAck"))

    def test_ack_negative(self):
        self.fail_code("XML_SCHEMA", self.xml.replace(b'"ACK"',b'"DENY"',1))

    def test_same_party(self):
        self.fail_code("SAME_PARTY", self.xml.replace(b"lab.receiver", b"lab.sender"))

    def test_same_key_different_ids(self):
        trust = p.parse_json(self.ctx["trust"])
        trust["receiver"]["publicKey"] = trust["sender"]["publicKey"]
        self.fail_code("SAME_KEY",ctx={**self.ctx,"trust":p.pretty(trust)})

    def test_untrusted_key(self):
        trust = p.parse_json(self.ctx["trust"])
        trust["sender"]["publicKey"] = p.encode(p.Ed25519PrivateKey.generate().public_key().public_bytes_raw())
        self.fail_code("BINDING",ctx={**self.ctx,"trust":p.pretty(trust)})

    def test_wrong_key_at_signing(self):
        ctx, keys = p.fixture_context()
        with self.assertRaisesRegex(p.Reject, "ROLE_KEY"):
            p.acknowledge("sender", keys["receiver"], self.raw, ctx, self.ex["id"], NOW)

    def test_sender_signature_tamper(self):
        self.fail_code("BAD_SIGNATURE", self.change(0, signature=p.encode(bytes(64))))

    def test_receiver_tamper_does_not_consume(self):
        self.fail_code("BAD_SIGNATURE",p.read(FIXED/"tampered.xml",p.MAX_XML))
        self.assertEqual(self.check(),self.raw)

    def test_copied_signature_other_role(self):
        self.fail_code("BAD_SIGNATURE", self.change(1,signature=self.acks[0]["signature"]))

    def test_ack_time_is_signed(self):
        self.fail_code("BAD_SIGNATURE",self.change(0,at=p.iso(NOW)))

    def test_ack_from_future(self):
        self.fail_code("ACK_TIME",self.change(1,at=p.iso(NOW+1)))

    def test_changed_exchange_id(self):
        self.fail_code("ACK_BINDING",p.assemble(dict(self.ex,id="b"*32),self.raw,*self.acks))

    def test_two_genuine_acks_different_exchanges(self):
        ctx, keys = p.fixture_context()
        ex = p.prepare(self.raw,ctx,"a"*32,NOW)
        s = p.acknowledge("sender", keys["sender"], self.raw, ctx, "a"*32, NOW)
        r = p.acknowledge("receiver", keys["receiver"], self.raw, ctx, "b"*32, NOW)
        self.fail_code("ACK_BINDING",p.assemble(ex,self.raw,s,r),ctx)
        r["exchangeHash"] = s["exchangeHash"]
        self.fail_code("BAD_SIGNATURE",p.assemble(ex,self.raw,s,r),ctx)

    def test_same_json_changed_whitespace(self):
        self.fail_code("BINDING",p.assemble(self.ex,self.raw+b"\n",*self.acks))

    def test_changed_block(self):
        self.fail_code("JSON_PREFLIGHT",p.assemble(self.ex,self.raw.replace(b'"0x10"',b'"0x11"'),*self.acks))

    def test_recomputed_checksums_still_need_both_signatures(self):
        r = p.parse_json(self.raw)
        del r["receipt_hash"]
        r["block"]["number"] = "0x11"
        r["receipt_hash"] = p.digest(p.compact(r))
        new = p.pretty(r)
        ex = p.prepare(new,self.ctx,self.ex["id"],NOW)
        acks = [dict(ack,exchangeHash=p.exchange_hash(ex)) for ack in self.acks]
        self.fail_code("BAD_SIGNATURE",p.assemble(ex,new,*acks))

    def test_changed_transaction(self):
        self.fail_code("JSON_PREFLIGHT",ctx=self.changed_context("transaction",value="0x6"))

    def test_changed_policy(self):
        self.fail_code("JSON_PREFLIGHT",ctx=self.changed_context("policy",maxNativeValueWei="101"))

    def test_runtime_binding(self):
        self.fail_code("BINDING",ctx={**self.ctx,"runtime":self.ctx["runtime"]+b"\n"})

    def test_upstream_runtime_forbids_payment(self):
        rt = p.parse_json(self.ctx["runtime"])
        rt["runtime_policy"]["payment_execution"] = True
        self.fail_code("RUNTIME_POLICY",ctx={**self.ctx,"runtime":p.pretty(rt)})

    def test_blocked_preflight_never_upgraded(self):
        ctx = self.changed_context("policy",recipients=[])
        raw = p.fixture_json(ctx,START)
        self.assertEqual(p.parse_json(raw)["decision"],"BLOCKED")
        self.fail_code("PREFLIGHT_BLOCKED",p.assemble(self.ex,raw,*self.acks),ctx)

    def test_execution_flag(self):
        raw = self.raw.replace(b'"execution_allowed": false', b'"execution_allowed": true')
        self.fail_code("PREFLIGHT_BLOCKED",p.assemble(self.ex,raw,*self.acks))

    def test_duplicate_json_field(self):
        self.fail_code("DUPLICATE_JSON_KEY",p.assemble(self.ex,b'{"decision":"BLOCKED",'+self.raw[1:],*self.acks))

    def test_plain_json_cannot_bypass_u2(self):
        self.fail_code("XML_SCHEMA",self.raw)

    def test_ttl_over_120s(self):
        raw = self.raw.replace(p.iso(END).encode(),p.iso(END+1).encode())
        self.fail_code("TTL",p.assemble(self.ex,raw,*self.acks))

    def test_future_creation(self):
        self.fail_code("OUTSIDE_WINDOW",now=START-1)

    def test_expiry_exclusive(self):
        self.fail_code("OUTSIDE_WINDOW",now=END)
        self.assertEqual(self.check(now=END-1),self.raw)

    def test_expiry_rechecked_at_commit(self):
        with patch.object(p,"clock",side_effect=[NOW, END]):
            with self.assertRaisesRegex(p.Reject,"OUTSIDE_WINDOW"):
                p.verify(self.xml,self.ctx,self.ledger)
        self.assertEqual(self.check(),self.raw)

    def test_replay_after_reopen(self):
        self.check()
        self.fail_code("REPLAY")

    def test_replay_resigned_new_exchange_id(self):
        self.check()
        ctx, keys = p.fixture_context()
        ex = p.prepare(self.raw,ctx,"c"*32,NOW)
        acks = [p.acknowledge(role, keys[role], self.raw, ctx, ex["id"], NOW) for role in p.ROLES]
        self.fail_code("REPLAY", p.assemble(ex,self.raw,*acks),ctx)

    def test_reused_exchange_id_new_receipt(self):
        self.check()
        ctx, keys = p.fixture_context()
        raw = p.fixture_json(ctx, NOW)
        ex = p.prepare(raw,ctx,self.ex["id"],NOW)
        acks = [p.acknowledge(role, keys[role], raw, ctx, ex["id"], NOW) for role in p.ROLES]
        self.fail_code("REPLAY", p.assemble(ex,raw,*acks),ctx)

    def test_two_concurrent_verifiers(self):
        def attempt(_):
            try:
                self.check()
                return "ACCEPT"
            except p.Reject as e:
                return str(e)
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(attempt,range(2))),["ACCEPT","REPLAY"])

    def test_missing_ledger(self):
        self.ledger.unlink()
        self.fail_code("LEDGER_UNAVAILABLE")
        self.assertFalse(self.ledger.exists())

    def test_corrupt_ledger(self):
        self.ledger.write_bytes(b"not sqlite")
        self.fail_code("LEDGER_UNAVAILABLE")

    def test_ledger_init_cannot_overwrite(self):
        with self.assertRaises(FileExistsError):
            p.init_ledger(self.ledger)

    def test_u_downgrade(self):
        self.fail_code("XML_SCHEMA",self.xml.replace(b'u="2"',b'u="1"'))

    def test_local_external_entity(self):
        self.fail_code("XML_FORBIDDEN",b'<!DOCTYPE Receipt [<!ENTITY x SYSTEM "file:///synthetic-do-not-open">]>'+self.xml)

    def test_network_external_dtd(self):
        self.fail_code("XML_FORBIDDEN",b'<!DOCTYPE Receipt SYSTEM "https://example.invalid/a.dtd">'+self.xml)

    def test_parameter_entity(self):
        self.fail_code("XML_FORBIDDEN",b'<!DOCTYPE Receipt [<!ENTITY % e SYSTEM "https://example.invalid/e">%e;]>'+self.xml)

    def test_internal_entity(self):
        self.fail_code("XML_FORBIDDEN",b'<!DOCTYPE Receipt [<!ENTITY a "b">]>'+self.xml)

    def test_utf16_dtd(self):
        self.fail_code("XML_FORBIDDEN",('<!DOCTYPE Receipt>'+self.xml.decode()).encode('utf-16'))

    def test_xinclude(self):
        self.fail_code("XML_NAMESPACE",self.xml.replace(b"</Receipt>",b'<xi:include xmlns:xi="http://www.w3.org/2001/XInclude" href="file:///synthetic"/></Receipt>'))

    def test_schema_location(self):
        self.fail_code("XML_NAMESPACE",self.xml.replace(b"<Receipt ",b'<Receipt xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="urn:test https://example.invalid/schema" '))

    def test_stylesheet(self):
        self.fail_code("XML_FORBIDDEN",b'<?xml-stylesheet href="https://example.invalid/x"?>'+self.xml)

    def test_oversize(self):
        self.fail_code("XML_SIZE",b"x"*(p.MAX_XML+1))

    def test_cli_independent_process_replay(self):
        d = self.d/"demo"
        def command(*args):
            proc = subprocess.run([sys.executable,"-B",str(p.ROOT/"pnpk.py"),*args],
                                  capture_output=True,timeout=30)
            return proc.returncode, json.loads(proc.stdout)
        self.assertEqual(command("demo",d)[0],0)
        args = ("verify",d/"receipt.xml","--context",d,"--ledger",d/"seen.sqlite3")
        code, result = command(*args,"--extract",d/"out.json")
        self.assertEqual((code,result["status"],result["execution_allowed"]),(0,"VERIFIED_ONCE",False))
        self.assertEqual(p.read(d/"out.json"),p.read(d/"receipt.json"))
        code, result = command(*args)
        self.assertEqual((code,result["reason"]),(2,"REPLAY"))

    def test_cli_pack_original_bytes(self):
        packed = self.d/"out.xml"
        result = subprocess.run([sys.executable,"-B",str(p.ROOT/"pnpk.py"),"pack",FIXED,packed],
                                capture_output=True,check=True,timeout=10)
        self.assertEqual(json.loads(result.stdout)["status"],"PACKAGED_UNVERIFIED")
        self.assertEqual(self.check(p.read(packed,p.MAX_XML)),self.raw)

    def test_legacy_json_still_verifies_in_aura_core(self):
        p.node("bridge.mjs", ["verify"], p.compact(dict(receipt=p.parse_json(self.raw),
               policy=p.parse_json(self.ctx["policy"]),transaction=p.parse_json(self.ctx["transaction"]),
               time=NOW)))

    def test_policy_ttl_shorter_than_receipt(self):
        self.fail_code("TTL",ctx=self.changed_context("policy",receiptTtlSeconds=60))

    def test_signature_algorithm_downgrade(self):
        self.fail_code("XML_SCHEMA", self.xml.replace(b'Ed25519',b'none'))
