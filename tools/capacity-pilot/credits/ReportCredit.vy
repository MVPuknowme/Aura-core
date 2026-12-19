#pragma version 0.4.3
#pragma evm-version cancun

# Local simulation. One service unit represents one licensed aggregate report.
# No raw inputs, token transfers, redemption for money or external calls.
LOCAL_CHAIN: constant(uint256) = 31337
UNIT_LIMIT: constant(uint256) = 1000
OPERATOR: immutable(address)
credits: public(HashMap[address, uint256])
used: public(HashMap[bytes32, bool])

@deploy
def __init__():
    assert chain.id == LOCAL_CHAIN and msg.sender != empty(address)
    OPERATOR = msg.sender

@external
def grant(beneficiary: address, units: uint256, proof: bytes32):
    assert chain.id == LOCAL_CHAIN and msg.sender == OPERATOR
    assert beneficiary != empty(address)
    assert 0 < units and units <= UNIT_LIMIT
    assert proof != empty(bytes32) and not self.used[proof]
    self.used[proof] = True
    self.credits[beneficiary] += units

@external
def consume(units: uint256):
    assert chain.id == LOCAL_CHAIN
    assert 0 < units and units <= UNIT_LIMIT
    assert self.credits[msg.sender] >= units
    self.credits[msg.sender] -= units
