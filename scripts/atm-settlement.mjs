import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { assessPayoutReadiness, reviewSettlement, rehearseSettlement } from '../lib/atm-settlement.mjs';

const [action = 'review', ...extra] = process.argv.slice(2);
function json(path) {
  const raw = readFileSync(path, 'utf8');
  if (raw.length > 65536) throw new Error();
  return JSON.parse(raw);
}
function privateFile(path) {
  if (!path || !isAbsolute(path) || !statSync(path).isFile()) throw new Error();
  return path;
}

let db;
try {
  if (extra.length || !['assess', 'review', 'rehearse'].includes(action)) throw new Error();
  const input = json(0);
  const control = action !== 'assess' && process.env.SKYGRID_ATM_TEST_CONTROL;
  const trusted = control ? json(privateFile(control)) : {};
  if (action === 'rehearse') {
    // A pre-created private journal, never a path supplied by the input.
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(privateFile(process.env.SKYGRID_ATM_TEST_JOURNAL));
  }
  const out = action === 'assess' ? assessPayoutReadiness(input) :
    db ? rehearseSettlement(input, trusted, db) : reviewSettlement(input, trusted);
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 2; // Even a matched rehearsal cannot release money.
} catch {
  console.log(JSON.stringify({ status: 'HOLD', payment_execution_allowed: false, funds_moved: false,
    reasons: ['invalid_command_input_or_configuration'] }));
  process.exitCode = 2;
} finally { db?.close(); }
