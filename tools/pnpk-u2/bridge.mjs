// The only provider used here is an in-memory test double. No RPC client is imported.
import { readFileSync } from 'node:fs';
import { verifyReceipt, preflightTransaction } from '../../lib/pnpk-transaction-preflight.mjs';
const { transaction, policy, receipt, time } = JSON.parse(readFileSync(0, 'utf8'));
if (process.argv[2] === 'verify') {
  if (!verifyReceipt(receipt, transaction, policy, time)) process.exit(2);
} else if (process.argv[2] === 'fixture') {
  const word = hex => '0x' + hex.slice(2).padStart(64, '0');
  const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const rpc = async method => {
    switch (method) {
      case 'eth_chainId': return transaction.chainId;
      case 'eth_getBlockByNumber': return {
        number:'0x10', hash:'0x'+'a'.repeat(64),
        timestamp:'0x'+Math.floor(time / 1000).toString(16)
      };
      case 'eth_getCode': return '0x';
      case 'eth_simulateV1': return [{calls:[{
        status:'0x1', gasUsed:'0x5208', returnData:'0x',
        logs:[{address:'0x'+'e'.repeat(40),
          topics:[transfer, word(transaction.from), word(transaction.to)],
          data:word(transaction.value)}]
      }]}];
      default: throw Error('unexpected method');
    }
  };
  const result = await preflightTransaction({transaction, policy, rpc, now:()=>time});
  process.stdout.write(JSON.stringify(result, null, 2)+'\n');
} else process.exit(1);
