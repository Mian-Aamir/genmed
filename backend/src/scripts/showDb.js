// Prints every table in the GenMed PostgreSQL database (read-only).
// Usage: npm run db:show
// Password hashes are truncated so the output can be shown on screen;
// they are never stored as plaintext.
import { query, closePool } from '../db.js';

const tableQueries = {
  users: `
    SELECT id, name, email, role,
           substring(password_hash, 1, 20) || '…' AS password_hash,
           created_at
    FROM users ORDER BY id`,
  medicine_requests: `
    SELECT 'GM-' || id AS reference, owner_id, medicine, category,
           quantity, notes, status, request_date
    FROM medicine_requests ORDER BY id`,
  review_requests: `
    SELECT id, patient_id, medicine_id, status, internal_note, reviewed_by, created_at
    FROM review_requests ORDER BY id`,
  medicines: `
    SELECT id, brand, formula, strength, form, price
    FROM medicines ORDER BY id`,
};

try {
  console.log('Database: PostgreSQL (DATABASE_URL)\n');
  for (const [table, sql] of Object.entries(tableQueries)) {
    const { rows } = await query(sql);
    console.log(`=== ${table} (${rows.length} rows) ===`);
    if (rows.length) console.table(rows);
    else console.log('(empty)\n');
  }
} catch (error) {
  console.error('[showDb] Error:', error.message);
  process.exit(1);
} finally {
  await closePool();
}
