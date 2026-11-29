import { config } from './config.js';
import { initSchema, seedMedicines, ensureDoctorAccount, ensureAdminAccount, closePool, query } from './db.js';
import { createApp } from './app.js';

// AVAILABILITY: Express 5 already forwards rejected promises from async route handlers to
// errorHandler. This is a last-resort net for any other promise rejection (timers, event
// callbacks): log it on the server and keep serving instead of letting Node exit.
process.on('unhandledRejection', (reason) => {
  console.error('[genmed-api] Unhandled promise rejection:', reason instanceof Error ? reason.message : reason);
});

(async () => {
  try {
    await initSchema();
    await seedMedicines();
    const doctor = await ensureDoctorAccount();
    if (doctor.reason === 'another-doctor-exists') {
      console.warn(
        '[genmed-api] WARNING: DOCTOR_EMAIL in .env does not match the existing doctor account. '
        + 'GenMed allows only one doctor, so no new doctor was created.',
      );
    }
    const { rows: [{ n: doctorCount }] } = await query("SELECT COUNT(*)::int AS n FROM users WHERE role = 'doctor'");
    if (doctorCount > 1) {
      console.warn(`[genmed-api] WARNING: ${doctorCount} doctor accounts exist; GenMed should have exactly one.`);
    }

    const admin = await ensureAdminAccount();
    if (admin.created) {
      console.log(`[genmed-api] Admin account created: ${admin.email}`);
    }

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
    // Express 5 calls this callback with an error when the port cannot be bound (for
    // example EADDRINUSE because another dev server is already running), so check it
    // instead of always printing "Listening".
    app.listen(config.port, config.host, async (error) => {
      if (error) {
        console.error(`[genmed-api] Could not listen on port ${config.port}: ${error.code || error.message}`);
        await closePool().catch(() => {});
        process.exit(1);
      }
      console.log(`[genmed-api] Listening on http://${config.host}:${config.port}`);
      console.log('[genmed-api] Database: PostgreSQL (DATABASE_URL)');
    });
  } catch (error) {
    console.error('[genmed-api] Startup error:', error.message);
    await closePool().catch(() => {});
    process.exit(1);
  }
})();
