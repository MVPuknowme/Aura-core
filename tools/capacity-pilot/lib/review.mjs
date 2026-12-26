import { match } from './market.mjs';
import { digest, packet } from './evidence.mjs';

// All external assertions, including funding and consent, remain unverified.
// Never use them to issue a credit or trade. Keep raw metadata out of the receipt.
export function review(frame, price = null, at = Date.now()) {
  if (!frame || Object.keys(frame).sort().join() !== 'bids,report') throw new Error('invalid frame');
  const fx = price?.status === 'INDICATIVE' ? price.ethUsdCents : null;
  const result = match({ ...frame, ethUsdCents: fx, quoteAt: Date.parse(price?.timestamp) }, at);
  return packet(
    {
      kind: 'analytics-translation',
      mode: 'unverified_metadata_preview',
      inputHash: digest(frame),
      reportHash: frame.report.contentHash,
      quoteSource: price?.source ?? null,
      quoteTime: price?.timestamp ?? null,
      ethUsdCents: fx,
      estimatedWei: result.estimatedWei,
      indicatedOwnerCents: result.ownerCents,
      indicatedGrossCents: result.grossCents,
      marketStatus: result.status,
      reason: result.reason,
      matchedBidHash: result.buyer ? digest(frame.bids.find((b) => b.buyer === result.buyer)) : null,
      settlement: 'HOLD',
      credits: 0,
      realizedCents: 0,
      rightsIndependentlyVerified: false,
      allowedToExecute: false,
    },
    new Date(at).toISOString(),
  );
}
