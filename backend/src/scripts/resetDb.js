// Drops and re-creates the public schema, then re-seeds. For development use only.
// SECURITY: refuses to run unless DATABASE_URL targets "genmed" or "genmed_test".
import { query, initSchema, seedMedicines, ensureDoctorAccount, closePool } from '../db.js';

const url = process.env.DATABASE_URL || '';
if (!url) { console.error('[resetDb] DATABASE_URL is not set.'); process.exit(1); }

let dbName = '';
try { dbName = new URL(url).pathname.replace(/^\//, ''); } catch { /* invalid URL */ }

if (dbName !== 'genmed' && dbName !== 'genmed_test') {
  console.error(`[resetDb] Safety check failed: DATABASE_URL points to "${dbName}".`);
  console.error('[resetDb] Only "genmed" and "genmed_test" are allowed. Aborting.');
  await closePool();
  process.exit(1);
}

console.log(`[resetDb] Resetting database: "${dbName}" ...`);

try {
  await query('DROP SCHEMA public CASCADE');
  await query('CREATE SCHEMA public');
  await initSchema();
  await seedMedicines();
  // Don't provision the doctor account into genmed_test; that database is for automated tests.
  if (dbName !== 'genmed_test') await ensureDoctorAccount();
  console.log(`[resetDb] Done. Database "${dbName}" reset successfully.`);
} catch (error) {
  console.error('[resetDb] Error:', error.message);
  process.exit(1);
} finally {
  await closePool();
}
