import express from 'express';
import { config } from './config.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { authRoutes }    from './routes/auth.js';
import { reviewRoutes }  from './routes/reviews.js';
import { requestRoutes } from './routes/requests.js';
import { query }         from './db.js';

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
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
        Vary:                           'Origin',
      });
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    return next();
  });

  // SECURITY: Small JSON bodies only.
  app.use(express.json({ limit: '10kb' }));

  // Public endpoints (no auth required).
  app.get('/api/health', async (_req, res) => {
    await query('SELECT 1');
    res.json({ ok: true, service: 'genmed-api', database: 'connected' });
  });

  app.get('/api/medicines', async (_req, res) => {
    const { rows } = await query(
      'SELECT id, brand, formula, strength, form, manufacturer, pack, price FROM medicines ORDER BY id',
    );
    res.json({ ok: true, medicines: rows });
  });

  app.use('/api/auth',     authRoutes(options));
  app.use('/api/reviews',  reviewRoutes());
  app.use('/api/requests', requestRoutes());

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
