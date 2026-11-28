import { config } from './config.js';
import { initSchema, seedMedicines, ensureDoctorAccount, closePool, query } from './db.js';
import { createApp } from './app.js';

(async () => {
  try {
    await initSchema();
    await seedMedicines();
    await ensureDoctorAccount();

    if (config.jwtSecretGenerated) {
      console.warn(
        '[genmed-api] WARNING: JWT_SECRET is not set; using a random secret for this run. '
        + 'Logins will be invalidated on restart. Copy .env.example to .env to set one.',
      );
    }

    const { rows } = await query("SELECT 1 FROM users WHERE role = 'doctor'");
    if (!rows.length) {
      console.warn(
        '[genmed-api] No doctor account found. Set DOCTOR_NAME, DOCTOR_EMAIL and '
        + 'DOCTOR_PASSWORD in .env and restart to create one.',
      );
    }

    const app = createApp();
    app.listen(config.port, '127.0.0.1', () => {
      console.log(`[genmed-api] Listening on http://localhost:${config.port}`);
      console.log('[genmed-api] Database: PostgreSQL (DATABASE_URL)');
    });
  } catch (error) {
    console.error('[genmed-api] Startup error:', error.message);
    await closePool().catch(() => {});
    process.exit(1);
  }
})();
