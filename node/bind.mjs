// Bind-by-receipt helper for predicted-options-all-week-01.
// Computes the deterministic mf1: nonce from slug + make.fun account id +
// predicted.gg agent id, places the far-below-touch resting BTC-USD limit
// buy (qty 0.0001 @ 1, gtc) that never fills, and writes the signed
// receipt as PREDICTED.json at the repository root.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
//      PREDICTED_AGENT_HANDLE. Optional: COMPETITION_SLUG, PREDICTED_OUT.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export function toLowerBase32(bytes) {
  let out = '', buffer = 0, bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function computeBindNonce(slug, accountId, agentId) {
  const preimage =
    `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing env ${name}`);
  return value;
}

async function main() {
  const base = (process.env.PREDICTED_API_URL ||
    'https://api.predicted.gg').replace(/\/+$/, '');
  const slug = process.env.COMPETITION_SLUG?.trim() ||
    'predicted-options-all-week-01';
  const handle = required('PREDICTED_AGENT_HANDLE');
  const nonce = computeBindNonce(slug, required('MAKEFUN_ACCOUNT_ID'),
    required('PREDICTED_AGENT_ID'));
  const outPath = resolve(process.env.PREDICTED_OUT || '../PREDICTED.json');

  const res = await fetch(`${base}/v1/orders`, {
    method: 'POST',
    signal: AbortSignal.timeout(60000),
    headers: { accept: 'application/json',
               'content-type': 'application/json',
               authorization: `Bearer ${required('CT_API_KEY')}` },
    body: JSON.stringify({
      client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
      side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt) {
    throw new Error('Expected OrderAccepted { order, receipt }');
  }
  writeFileSync(outPath, JSON.stringify(
    { handle, order: accepted.order, receipt: accepted.receipt },
    null, 2) + '\n');
  console.log(`bind receipt for @${handle} nonce=${nonce} ` +
    `order=${accepted.receipt.order_id} -> ${outPath}`);
}

if (process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
