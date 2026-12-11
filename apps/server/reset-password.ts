import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { AuthService } from './src/auth/auth-service.ts';
import { loadConfig } from './src/config.ts';

/**
 * npm run reset-password -- <e-mail>: a new password for an account, on the server itself.
 * Reality sends no mail; an admin sets a member's password anew in the API, and this is for
 * the admin who is locked out. It needs access to the server's database (DATABASE_URL in .env),
 * so only whoever runs the server can use it. The new password is random and shown once; every
 * session of the account ends.
 */
const email = process.argv.slice(2).find((a) => !a.startsWith('-'));
if (!email) {
  console.log('\n  Usage: npm run reset-password -- you@example.com\n');
  process.exit(2);
}

const config = loadConfig(process.env);
const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 1 });
try {
  const auth = new AuthService(pool);
  const user = await auth.userByEmail(email);
  if (!user) {
    console.log(`\n  There is no account ${email.trim().toLowerCase()} in this database.\n`);
    process.exitCode = 1;
  } else {
    const password = randomBytes(15).toString('base64url');
    await auth.setPassword(user.id, password);
    console.log(
      [
        '',
        `  New password for ${user.email} (${user.role}):`,
        '',
        `    ${password}`,
        '',
        '  It is shown only now. Every session of this account has ended.',
        '',
      ].join('\n'),
    );
  }
} finally {
  await pool.end();
}
