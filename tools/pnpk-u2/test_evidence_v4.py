"""Unit tests for offline 1auth and PNPK=2 naming; fixtures are entirely synthetic."""
import plistlib
import unittest
from pathlib import Path
from evidence_v4 import Reject, evaluate, parse_config, inspect_archive

CONFIG = (Path(__file__).parent / "evidence-v4.xml").read_bytes()


def archive(host="login.coinbase.com", error=True):
    return plistlib.dumps({"WebMainResource": {"WebResourceURL": f"https://{host}/recovery?oauth_challenge=synthetic-private",
                          "WebResourceData": b"Connect to the same network and try again" if error else b"other"},
                          "WebSubresources": [{"WebResourceData": b"idv.unauthorized.title.v2"}]}, fmt=plistlib.FMT_BINARY)


class EvidenceV4Tests(unittest.TestCase):
    def test_labels(self):
        r = parse_config(CONFIG)
        self.assertEqual((r["authentication_layer"], r["pnpk"], r["provider_authentication"]), ("1auth", 2, "OAuth2"))

    def test_no_provider_return(self):
        r = evaluate(CONFIG)
        self.assertIsNone(r["provider_return"])
        self.assertEqual(r["return_match"], "NOT_VERIFIED")

    def test_gate_is_hold(self):
        r = evaluate(CONFIG)
        self.assertEqual(r["authorization_gate"], "HOLD")
        self.assertEqual(r["wallet_mode"], "read-only")
        self.assertTrue(r["fail_closed"])
        for key in ("execution_allowed", "wallet_signing_allowed", "transaction_broadcast_allowed", "provider_permissions_verified"):
            self.assertIs(r[key], False)

    def test_rejects_u1(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'u="2"', b'u="1"'))

    def test_rejects_0auth(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'>1auth<', b'>0auth<'))

    def test_rejects_pnpk_zero(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'<pnpk_value>2', b'<pnpk_value>0'))

    def test_provider_oauth_cannot_be_bypassed(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'>OAuth2<', b'>1auth<'))

    def test_rejects_false_received_status(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'NOT_VERIFIED', b'RECEIVED'))

    def test_rejects_bare_two(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'<observed_return status="NOT_VERIFIED"/>', b'<observed_return status="NOT_VERIFIED">2</observed_return>'))

    def test_rejects_write(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'read-only', b'read-write'))

    def test_rejects_fail_open(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'>true<', b'>false<'))

    def test_rejects_duplicate_fields(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'</config>', b'<expected_return>2</expected_return></config>'))

    def test_rejects_xml_entities(self):
        self.assertRaises(Reject, parse_config, CONFIG.replace(b'<pnpk u=', b'<!DOCTYPE pnpk [<!ENTITY x SYSTEM "file:///tmp/private">]><pnpk u='))

    def test_rejects_missing_declaration(self):
        self.assertRaises(Reject, parse_config, CONFIG.split(b'\n', 1)[1])

    def test_archive_error_and_no_secrets(self):
        result = evaluate(CONFIG, archive())
        self.assertEqual(result['archive']['idv_error'], 'OBSERVED_IN_ARCHIVE')
        self.assertNotIn('synthetic-private', repr(result))
        self.assertFalse(result['archive']['source_authenticated'])
        self.assertEqual(result['authorization_gate'], 'HOLD')

    def test_missing_error_not_success(self):
        r = evaluate(CONFIG, archive(error=False))
        self.assertEqual(r['archive']['idv_error'], 'NOT_FOUND')
        self.assertIsNone(r['provider_return'])
        self.assertEqual(r['authorization_gate'], 'HOLD')

    def test_wrong_archive_host(self):
        self.assertRaises(Reject, inspect_archive, archive(host='login.coinbase.com.example.org'))

    def test_malformed_archive(self):
        self.assertRaises(Reject, inspect_archive, b'not an archive')

    def test_corrupt_binary_plist(self):
        self.assertRaises(Reject, inspect_archive, b'bplist00garbage')


if __name__ == '__main__':
    unittest.main()
