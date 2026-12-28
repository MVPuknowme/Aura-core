#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectNonEmergencyCapacity } from '../lib/autodrill-non-emergency-capacity.mjs';

// This file is prepared by the local operator. Never take trust keys, emergency
// state or verified equipment proofs from the submitted locations manifest.
export function buildDraft(manifest, trusted = {}) {
  const request = { ...(manifest.request ?? {}), locations: manifest.locations };
  const plan = selectNonEmergencyCapacity(request, trusted);
  return {
    ...plan,
    collection_draft: {
      intent: 'help_ethereum_non_emergency',
      included_locations: plan.recommendations,
      held_locations: plan.held,
      recommended_order: plan.recommendations.map(({ id, lane, score }) => ({ id, lane, score })),
      resource_drafts: plan.resource_drafts,
      distribution_policy: {
        current_state: 'draft_only', payout_execution: 'disabled',
        settlement_execution: 'disabled', token_movement: 'disabled',
        next_required_action: 'Review evidence and value; execution requires a separate control path.'
      }
    }
  };
}

async function main() {
  const manifestPath = process.env.SKYGRID_ETH_LOCATIONS_MANIFEST || process.argv[2] ||
    'config/ethereum-build-locations.example.json';
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  const contextPath = process.env.SKYGRID_ETH_CAPACITY_CONTEXT;
  const trusted = contextPath ? JSON.parse(await fs.readFile(contextPath, 'utf8')) : {};
  const draft = buildDraft(manifest, trusted);
  const outputDir = process.env.SKYGRID_ETH_COLLECTION_DIR || path.join(process.cwd(), '.skygrid', 'ethereum-collection-drafts');
  await fs.mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, `ethereum-collection-draft-${Date.now()}.json`);
  await fs.writeFile(outputPath, JSON.stringify(draft, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status: draft.status, reason: draft.reason,
    draft_path: outputPath, allowedToExecute: false }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error(JSON.stringify({ status: 'HOLD', reason: 'local_input_or_output_failed', allowedToExecute: false }));
    process.exitCode = 1;
  });
}
