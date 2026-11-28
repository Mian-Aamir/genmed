// One-off helper: creates the genmed_test PostgreSQL database if it does not exist.
// Run with: node --env-file-if-exists=.env src/scripts/createTestDb.js
// SECURITY: reads credentials only from process.env.DATABASE_URL — never prints them.
import pg from 'pg';

const { Client } = pg;

const url = process.env.DATABASE_URL;
if (!url) { console.error('[createTestDb] DATABASE_URL is not set.'); process.exit(1); }

// Connect to the built-in 'postgres' maintenance database so we can run CREATE DATABASE.
const adminUrl = url.replace(/\/[^/?]+(\?.*)?$/, '/postgres$1');
const client   = new Client({ connectionString: adminUrl });

await client.connect();
try {
  await client.query('CREATE DATABASE genmed_test');
  console.log('[createTestDb] Database genmed_test created successfully.');
} catch (error) {
  if (error.code === '42P04') {
    console.log('[createTestDb] genmed_test already exists — nothing to do.');
  } else {
    console.error('[createTestDb] Error:', error.message);
    process.exit(1);
  }
} finally {
  await client.end();
}
