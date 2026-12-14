// Creates a super admin with a random password that is printed once and must be changed at the
// first sign-in. Replaces the old seed that put a well-known password into every database (#5).
//
//   npm run create-admin -- --email someone@elloraepc.com --name "IT Admin" [--local]
//
// Without --local it writes to the production (remote) database, so you are asked to confirm.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import bcrypt from 'bcryptjs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const email = (opt('email') || '').trim().toLowerCase();
const name = (opt('name') || 'IT Admin').trim();
const local = args.includes('--local');

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Usage: npm run create-admin -- --email someone@elloraepc.com [--name "IT Admin"] [--local]');
  process.exit(1);
}

if (!local) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Create super admin ${email} in the PRODUCTION database? Type yes: `);
  rl.close();
  if (answer.trim().toLowerCase() !== 'yes') process.exit(1);
}

const password = randomBytes(12).toString('base64url');
const hash = bcrypt.hashSync(password, 10);
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sql = `INSERT INTO users (email, password_hash, name, role, permissions, active, must_change_password)
VALUES (${q(email)}, ${q(hash)}, ${q(name)}, 'super_admin', '[]', 1, 1)
ON CONFLICT(email) DO NOTHING;`;

// Through a temporary file: quoting SQL on a Windows command line is fragile.
const dir = mkdtempSync(join(tmpdir(), 'ellora-admin-'));
const file = join(dir, 'admin.sql');
writeFileSync(file, sql);
try {
  execFileSync('npx', ['wrangler@4', 'd1', 'execute', 'ellora-mdm-db', local ? '--local' : '--remote', `--file=${file}`], {
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: process.platform === 'win32'
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\nSuper admin: ${email}`);
console.log(`Temporary password (shown once, must be changed at first sign-in): ${password}\n`);
console.log('If the email already existed, nothing was changed.');
