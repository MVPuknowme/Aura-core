"""One disposable party in the local demonstration. Pipes carry public data only."""
from pathlib import Path
import sys
import pnpk as p


def main():
    role, directory = sys.argv[1:]
    p.require(role in p.ROLES, "ROLE")
    key = p.Ed25519PrivateKey.generate()
    pin = dict(id="lab."+role, publicKey=p.encode(key.public_key().public_bytes_raw()))
    print(p.compact(pin).decode("ascii"), flush=True)
    request = p.parse_json(sys.stdin.buffer.readline(1024))
    # Independently check the original JSON, trusted runtime, policy, identity and peer pin.
    ctx = p.context(directory)
    p.require(p.parse_json(ctx["trust"])[role] == pin, "TRUST")
    ack = p.acknowledge(role, key, p.read(Path(directory)/"receipt.json"), ctx,
                        request["id"], request["test_ms"])
    print(p.compact(ack).decode("ascii"), flush=True)


if __name__ == "__main__":
    main()
