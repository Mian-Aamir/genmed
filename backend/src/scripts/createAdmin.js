// Admin seed / CLI:  npm run admin:create
// Reads ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD from .env. Prints the email only, never
// the password or its hash.
import { closePool, ensureAdminAccount, initSchema } from '../db.js';

try {
  await initSchema();
  const result = await ensureAdminAccount();
  if (result.reason === 'not-configured') {
    console.log('Set ADMIN_EMAIL and ADMIN_PASSWORD (and optionally ADMIN_NAME) in backend/.env, then run this again.');
    process.exitCode = 1;
  } else {
    console.log(result.created ? `Admin account created: ${result.email}` : `Admin account already exists: ${result.email}`);
  }
} catch (error) {
  console.error('Could not create the admin account:', error.message);
  process.exitCode = 1;
} finally {
  await closePool();
}
