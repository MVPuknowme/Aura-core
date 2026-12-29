"""Exercise Vyper bytecode in volatile Py-EVM state without transactions or RPC."""

import argparse
import hashlib
import json
import re
from pathlib import Path

import vyper
from eth.chains.base import MiningChain
from eth.db.atomic import AtomicDB
from eth.exceptions import Revert
from eth.vm.forks.cancun import CancunVM
from eth_abi import encode
from eth_utils import keccak

# Synthetic addresses are just VM message labels. No keys exist in this test.
OPERATOR, READER, OTHER, TARGET = [bytes([v]) * 20 for v in (17, 34, 51, 68)]
DEFAULT_PROOF = hashlib.sha256(b"mock-licensed-aggregate-report-01").hexdigest()


def machine(chain_id):
    chain = MiningChain.configure(
        __name__="LocalFixture", chain_id=chain_id, vm_configuration=((0, CancunVM),)
    )
    return chain.from_genesis(
        AtomicDB(), dict(difficulty=0, gas_limit=10_000_000, timestamp=1), {}
    ).get_vm()


def call_data(signature, *args):
    types = signature.partition("(")[2][:-1].split(",")
    return keccak(text=signature)[:4] + encode(types, args)


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def execute(vm, code, sender, data=b"", value=0, reject=False):
    checkpoint = vm.state.snapshot()
    result = vm.execute_bytecode(
        origin=sender, gas_price=0, gas=1_000_000, to=TARGET, sender=sender,
        value=value, data=data, code=code
    )
    if result.is_error:
        vm.state.revert(checkpoint)
        check(reject and isinstance(result.error, Revert), "Unexpected EVM error")
    else:
        vm.state.commit(checkpoint)
        check(not reject, "Expected EVM rejection")
    return result.output


def simulate(proof):
    source = Path(__file__).with_name("ReportCredit.vy").read_bytes()
    artifact = vyper.compile_code(source.decode(), output_formats=["bytecode", "abi"])
    functions = {f["name"]: f["stateMutability"] for f in artifact["abi"]
                 if f["type"] == "function"}
    check(functions == {"grant": "nonpayable", "consume": "nonpayable",
                        "credits": "view", "used": "view"}, "Unexpected ABI")
    init = bytes.fromhex(artifact["bytecode"][2:])
    vm, other_chain = machine(31337), machine(31338)
    # Execute constructor bytes as a plain computation. Never create an account
    # with code, submit a transaction, store a key, or connect to a provider.
    runtime = execute(vm, init, OPERATOR)
    check(bool(runtime), "Empty runtime")
    execute(other_chain, init, OPERATOR, reject=True)
    execute(vm, init, bytes(20), reject=True)

    def grant(who, amount, proof_id):
        return call_data("grant(address,uint256,bytes32)", who, amount, proof_id)

    def consume(amount):
        return call_data("consume(uint256)", amount)

    def read(signature, arg):
        output = execute(vm, runtime, READER, call_data(signature, arg))
        check(len(output) == 32, "Bad ABI read")
        return int.from_bytes(output, "big")

    def units(who):
        return read("credits(address)", who)

    denied = ["wrong_chain_init", "zero_operator"]
    data = grant(READER, 1, proof)
    cases = [
        ("other_chain", other_chain, OPERATOR, data, 0),
        ("wrong_operator", vm, OTHER, data, 0),
        ("empty_proof", vm, OPERATOR, grant(READER, 1, bytes(32)), 0),
        ("empty_beneficiary", vm, OPERATOR, grant(bytes(20), 1, proof), 0),
        ("zero_grant", vm, OPERATOR, grant(READER, 0, proof), 0),
        ("over_limit", vm, OPERATOR, grant(READER, 1001, proof), 0),
        ("ether_with_grant", vm, OPERATOR, data, 1),
        ("ether_only", vm, OPERATOR, b"", 1),
    ]
    for name, sandbox, caller, payload, value in cases:
        execute(sandbox, runtime, caller, payload, value, reject=True)
        denied.append(name)
    check(units(READER) == 0 and read("used(bytes32)", proof) == 0, "Failed grant persisted")
    execute(vm, runtime, OPERATOR, data)
    check(units(READER) == 1 and read("used(bytes32)", proof) == 1, "Grant failed")

    for name, actor, payload in [
        ("replay", OPERATOR, data),
        ("replay_other_beneficiary", OPERATOR, grant(OTHER, 1, proof)),
        ("spend_other_balance", OTHER, consume(1)),
        ("zero_consume", READER, consume(0)),
        ("overspend", READER, consume(2)),
        ("transfer", READER, call_data("transfer(address,uint256)", OTHER, 1)),
    ]:
        execute(vm, runtime, actor, payload, reject=True)
        denied.append(name)
    check(units(READER) == 1 and units(OTHER) == 0, "Unexpected balance change")
    execute(vm, runtime, READER, consume(1))
    execute(vm, runtime, READER, consume(1), reject=True)
    execute(vm, runtime, OPERATOR, data, reject=True)
    denied.extend(["reuse_credit", "reuse_spent_proof"])
    check(units(READER) == 0 and read("used(bytes32)", proof) == 1, "Consumption failed")

    # Exercise the inclusive upper boundary with a second synthetic batch.
    batch = hashlib.sha256(b"mock-batch:" + proof).digest()
    execute(vm, runtime, OPERATOR, grant(OTHER, 1000, batch))
    check(units(OTHER) == 1000, "Maximum grant failed")
    execute(vm, runtime, OTHER, consume(1000))
    check(units(OTHER) == 0 and not vm.state.get_code(TARGET), "Unexpected persistent code")
    return {
        "status": "PASS", "mode": "synthetic_local_evm", "chainId": 31337,
        "sourceSha256": hashlib.sha256(source).hexdigest(), "proof": proof.hex(),
        "unit": "one completed licensed aggregate analytics report",
        "granted": 1, "consumed": 1, "remaining": units(READER),
        "boundaryBatch": {"granted": 1000, "consumed": 1000, "remaining": 0},
        "rejections": denied, "monetaryValue": False, "transferable": False,
        "rpcCalls": 0, "transactions": 0, "deployed": False, "signed": False
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--proof", default=DEFAULT_PROOF, help="Opaque 64-hex synthetic proof ID")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-fA-F]{64}", args.proof) or not int(args.proof, 16):
        parser.error("Expected one nonzero 64-hex synthetic proof ID")
    print(json.dumps(simulate(bytes.fromhex(args.proof)), sort_keys=True))
