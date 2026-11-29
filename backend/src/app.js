import express from 'express';
import { config } from './config.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { authRoutes }    from './routes/auth.js';
import { reviewRoutes }  from './routes/reviews.js';
import { requestRoutes } from './routes/requests.js';
import { adminRoutes }   from './routes/admin.js';
import { companyRoutes } from './routes/company.js';
import { query }         from './db.js';

// Only the two price-list import endpoints accept up to 1 MB (CSV text); everything else 10 KB.
const IMPORT_PATHS = ['/api/company/medicines/import', '/api/admin/medicines/import'];

/**
 * Creates and configures the Express app.
 * @param {object} options  Forwarded to authRoutes: { bcryptRounds, now }
 */
export function createApp(options = {}) {
  const app = express();
  app.disable('x-powered-by');

  // Basic security headers for a JSON API.
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options':        'DENY',
      'Referrer-Policy':        'no-referrer',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
      'Cache-Control':          'no-store',
    });
    next();
  });

  // CORS for the Vite dev server only.
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin === config.corsOrigin) {
      res.set({
        'Access-Control-Allow-Origin':  origin,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-GenMed-Client',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        Vary:                           'Origin',
      });
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    return next();
  });

  // SECURITY: Small JSON bodies only. The import endpoints get a larger, still bounded limit;
  // express.json skips a body that is already parsed, so the 10 KB parser does not run twice.
  app.use(IMPORT_PATHS, express.json({ limit: '1mb' }));
  app.use(express.json({ limit: '10kb' }));

  // Public endpoints (no auth required).
  app.get('/api/health', async (_req, res) => {
    await query('SELECT 1');
    res.json({ ok: true, service: 'genmed-api', database: 'connected' });
  });

  // The ONE public medicine search: medicines added by the admin (and the sample data) plus
  // those of APPROVED pharma companies. Deleted medicines, and medicines of a pending, rejected
  // or suspended company, are hidden.
  // When the SAME product (same brand, strength, form and pack, ignoring letter case and all
  // spaces, so "500mg" = "500 mg") is listed more than once, e.g. Panadol by the admin at Rs 40 and by a company at
  // Rs 35, only the cheapest one is shown (DISTINCT ON keeps the first row of each product
  // after ordering by price). Results are then sorted cheapest first.
  app.get('/api/medicines', async (_req, res) => {
    const { rows } = await query(
      `SELECT id, brand, formula, strength, form, manufacturer, pack, price FROM (
         SELECT DISTINCT ON (product) m.id, m.brand, m.formula, m.strength, m.form, m.manufacturer, m.pack, m.price
         FROM (
           SELECT m.*, lower(regexp_replace(m.brand || '|' || m.strength || '|' || m.form || '|' || m.pack, '\\s+', '', 'g')) AS product
           FROM medicines m LEFT JOIN companies c ON c.id = m.company_id
           WHERE m.deleted_at IS NULL AND (m.company_id IS NULL OR c.status = 'approved')
         ) m
         ORDER BY product, m.price, m.id
       ) cheapest
       ORDER BY price, id`,
    );
    res.json({ ok: true, medicines: rows });
  });

  app.use('/api/auth',     authRoutes(options));
  app.use('/api/reviews',  reviewRoutes());
  app.use('/api/requests', requestRoutes());
  app.use('/api/admin',    adminRoutes());
  app.use('/api/company',  companyRoutes());

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
