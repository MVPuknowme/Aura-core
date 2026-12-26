"""Offline 1auth / PNPK=2 evidence profile. Not an authentication or execution adapter."""
import argparse
import hashlib
import json
import plistlib
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlsplit

MAX_XML = 16_384
MAX_ARCHIVE = 16 * 1024 * 1024
DECLARATION = b'<?xml version="1.0" encoding="UTF-8"?>'
TEXT_FIELDS = {
    "authentication_layer": "1auth",
    "pnpk_value": "2",
    "provider": "Coinbase",
    "provider_authentication": "OAuth2",
    "expected_return": "2",
    "observed_return": None,
    "wallet_mode": "read-only",
    "fail_closed": "true",
    "authorization_gate": "HOLD",
}


class Reject(ValueError):
    pass


def require(condition, reason):
    if not condition:
        raise Reject(reason)


def bounded_read(path, limit):
    with Path(path).open("rb") as stream:
        raw = stream.read(limit + 1)
    require(0 < len(raw) <= limit, "INPUT_SIZE")
    return raw


def no_mixed_content(node):
    return not (node.text or "").strip() and all(not (child.tail or "").strip() for child in node)


def parse_config(raw):
    """Accept the exact local HOLD profile only; untrusted XML cannot authorize a write."""
    require(type(raw) is bytes and 0 < len(raw) <= MAX_XML, "XML_SIZE")
    require(raw.startswith(DECLARATION), "XML_UTF8_DECLARATION")
    body = raw[len(DECLARATION):]
    require(body.isascii() and not any(mark in body for mark in (b"\0", b"<!", b"<?", b"&")), "XML_FORBIDDEN")
    try:
        root = ET.fromstring(body)
    except ET.ParseError as exc:
        raise Reject("XML_INVALID") from exc
    require(root.tag == "pnpk" and root.attrib == {"u": "2"} and no_mixed_content(root), "PNPK_U2")
    require([child.tag for child in root] == ["profile", "config"], "XML_STRUCTURE")
    profile, config = root
    require(profile.attrib == {} and len(profile) == 0 and profile.text == "pnpk.evidence.v4", "PROFILE")
    require(config.attrib == {} and no_mixed_content(config) and [x.tag for x in config] == list(TEXT_FIELDS), "CONFIG_FIELDS")
    for node in config:
        expected_attributes = {"status": "NOT_VERIFIED"} if node.tag == "observed_return" else {}
        require(len(node) == 0 and node.attrib == expected_attributes and node.text == TEXT_FIELDS[node.tag], "CONFIG_VALUE:" + node.tag)
    return {"profile": profile.text, "authentication_layer": "1auth", "pnpk": 2,
            "provider": "Coinbase", "provider_authentication": "OAuth2", "expected_return": 2}


def inspect_archive(raw):
    """Inspect local binary Safari archive only. No JavaScript, network calls, or secrets exported."""
    require(type(raw) is bytes and 0 < len(raw) <= MAX_ARCHIVE and raw.startswith(b"bplist00"), "ARCHIVE_FORMAT")
    try:
        archive = plistlib.loads(raw, fmt=plistlib.FMT_BINARY)
        main = archive["WebMainResource"]
        url = urlsplit(main["WebResourceURL"])
        html = main["WebResourceData"]
        resources = archive.get("WebSubresources", [])
        require(url.scheme == "https" and url.netloc == "login.coinbase.com" and url.path == "/recovery", "ARCHIVE_ROUTE")
        require(type(html) is bytes and type(resources) is list, "ARCHIVE_STRUCTURE")
        error = b"Connect to the same network and try again" in html and any(
            type(r) is dict and type(r.get("WebResourceData")) is bytes and
            b"idv.unauthorized.title.v2" in r["WebResourceData"] for r in resources)
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, RecursionError, IndexError) as exc:
        if isinstance(exc, Reject):
            raise
        raise Reject("ARCHIVE_INVALID") from exc
    return {"sha256": hashlib.sha256(raw).hexdigest(), "route": "https://login.coinbase.com/recovery",
            "idv_error": "OBSERVED_IN_ARCHIVE" if error else "NOT_FOUND",
            "source_authenticated": False}


def evaluate(config_bytes, archive_bytes=None):
    config = parse_config(config_bytes)
    archive = inspect_archive(archive_bytes) if archive_bytes is not None else None
    # A matching number or XML status is not an authenticated provider response.
    # This adapter has no provider trust configuration or live auth transport.
    return {**config, "config_sha256": hashlib.sha256(config_bytes).hexdigest(), "archive": archive,
            "provider_return": None, "return_match": "NOT_VERIFIED", "wallet_mode": "read-only",
            "authorization_gate": "HOLD", "provider_permissions_verified": False,
            "execution_allowed": False, "wallet_signing_allowed": False,
            "transaction_broadcast_allowed": False, "fail_closed": True,
            "mode": "OFFLINE_EVIDENCE_ONLY"}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("--archive", type=Path, help="optional private local Safari binary webarchive")
    args = parser.parse_args(argv)
    try:
        config = bounded_read(args.config, MAX_XML)
        archive = bounded_read(args.archive, MAX_ARCHIVE) if args.archive is not None else None
        print(json.dumps(evaluate(config, archive), indent=2, sort_keys=True))
        return 0  # A local inspection completed, not auth success.
    except (Reject, OSError) as exc:
        print(json.dumps({"authorization_gate": "HOLD", "execution_allowed": False,
                          "error": str(exc) if isinstance(exc, Reject) else "LOCAL_IO"}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
