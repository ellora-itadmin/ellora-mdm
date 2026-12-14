// Signs web/public/agent-update/manifest.json with the Ellora update-signing key (ECDSA P-256,
// raw r||s signature, base64) and writes manifest.sig next to it. Agents from 2026.12.14.1 refuse any
// update whose manifest does not carry a valid signature (security audit #2).
//
//   node scripts/sign-manifest.mjs <manifest.json> [path-to-private-key.pem]
//
// The private key is kept OUTSIDE the repository (default: %USERPROFILE%\.ellora-mdm\update-signing-key.pem
// or the ELLORA_UPDATE_SIGNING_KEY environment variable). Back it up somewhere safe: without it no
// future update can be installed by the agents.
import { readFileSync, writeFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

const manifestPath = process.argv[2];
const keyPath = process.argv[3] || process.env.ELLORA_UPDATE_SIGNING_KEY || join(homedir(), '.ellora-mdm', 'update-signing-key.pem');
if (!manifestPath) {
  console.error('Usage: node scripts/sign-manifest.mjs <manifest.json> [key.pem]');
  process.exit(1);
}

const key = createPrivateKey(readFileSync(keyPath));
const data = readFileSync(manifestPath);
const signature = sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' });
if (!verify('sha256', data, { key: createPublicKey(key), dsaEncoding: 'ieee-p1363' }, signature)) {
  throw new Error('Signature self-check failed');
}
writeFileSync(join(dirname(manifestPath), 'manifest.sig'), signature.toString('base64'));
console.log(`Signed ${manifestPath}`);
console.log(`Public key: ${createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')}`);
