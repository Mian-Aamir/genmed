// Local, read-only database viewer for development.
// Usage: npm run db:browse  ->  open http://localhost:4001
// Auto-refreshes every 5 seconds. Never writes to the database.
import { createServer } from 'node:http';
import { query, closePool } from '../db.js';

const PORT = Number(process.env.DB_BROWSER_PORT) || 4001;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const escapeHtml = v =>
  String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const quoteIdentifier = name => `"${name.replaceAll('"', '""')}"`;

function renderCell(colName, value) {
  if (value === null || value === undefined) return '<span class="null">NULL</span>';
  if (colName === 'password_hash') {
    return `<code>${escapeHtml(String(value).slice(0, 20))}…</code> <span class="tag">bcrypt</span>`;
  }
  return escapeHtml(value instanceof Date ? value.toISOString() : value);
}

// ---------------------------------------------------------------------------
// Page builder
// ---------------------------------------------------------------------------
async function buildPage(selected) {
  // List all user tables in the public schema.
  const { rows: tableRows } = await query(
    `SELECT table_name AS name
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
  );
  const tables = tableRows.map(r => r.name);
  if (!tables.length) return '<p>No tables found in this database.</p>';

  // Row counts.
  const counts = Object.fromEntries(
    await Promise.all(
      tables.map(async name => {
        const { rows } = await query(`SELECT COUNT(*)::int AS n FROM ${quoteIdentifier(name)}`);
        return [name, rows[0].n];
      }),
    ),
  );

  const current = tables.includes(selected) ? selected
    : (tables.includes('users') ? 'users' : tables[0]);

  // Column metadata for the selected table.
  const { rows: colRows } = await query(
    `SELECT column_name AS name, data_type AS type,
            (column_name = 'id') AS pk
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position`,
    [current],
  );

  // Data rows — newest first; fall back to unordered if the table has no "id" column.
  const { rows: dataRows } = await query(
    `SELECT * FROM ${quoteIdentifier(current)} ORDER BY id DESC LIMIT 500`,
  ).catch(() =>
    query(`SELECT * FROM ${quoteIdentifier(current)} LIMIT 500`),
  );

  // Build HTML.
  const nav = tables.map(name =>
    `<a href="/?table=${encodeURIComponent(name)}" class="${name === current ? 'active' : ''}">
       ${escapeHtml(name)} <span class="count">${counts[name]}</span>
     </a>`).join('');

  const head = colRows.map(c =>
    `<th>${escapeHtml(c.name)}<small>${escapeHtml(c.type)}${c.pk ? ' · PK' : ''}</small></th>`,
  ).join('');

  const body = dataRows.length
    ? dataRows.map(row =>
        `<tr>${colRows.map(c => `<td>${renderCell(c.name, row[c.name])}</td>`).join('')}</tr>`,
      ).join('')
    : `<tr><td colspan="${colRows.length}" class="empty">No rows yet.</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="refresh" content="5">
  <title>GenMed database</title>
  <style>
    :root{--bg:#f6f8f7;--card:#fff;--ink:#173b37;--muted:#5d716d;--line:#d9e3e0;--accent:#0b7a6c;--mint:#e6f4f0}
    @media(prefers-color-scheme:dark){:root{--bg:#0f1716;--card:#162220;--ink:#e3efec;--muted:#9db3ae;--line:#2a3b38;--accent:#4cc3b0;--mint:#1d302d}}
    *{box-sizing:border-box}body{margin:0;font:14px/1.5 system-ui,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink)}
    header{padding:20px 24px;border-bottom:1px solid var(--line);background:var(--card)}
    h1{margin:0;font-size:20px}header p{margin:4px 0 0;color:var(--muted);font-size:13px}
    nav{display:flex;flex-wrap:wrap;gap:8px;padding:16px 24px 0}
    nav a{padding:8px 14px;border:1px solid var(--line);border-radius:999px;background:var(--card);color:var(--ink);text-decoration:none;font-weight:600}
    nav a.active{background:var(--accent);border-color:var(--accent);color:#fff}
    .count{opacity:.75;font-weight:400;margin-left:4px}
    main{padding:16px 24px 32px}.wrap{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--card)}
    table{border-collapse:collapse;width:100%}th,td{padding:9px 12px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
    th{background:var(--mint);position:sticky;top:0;white-space:nowrap}th small{display:block;font-weight:400;color:var(--muted);font-size:11px}
    td{max-width:360px;overflow-wrap:anywhere}tr:last-child td{border-bottom:0}
    .null{color:var(--muted);font-style:italic}.tag{font-size:11px;color:var(--accent)}.empty{text-align:center;color:var(--muted);padding:28px}
    footer{padding:0 24px 24px;color:var(--muted);font-size:12px}
  </style>
</head>
<body>
<header>
  <h1>GenMed database <span style="font-weight:400;color:var(--muted)">· read-only</span></h1>
  <p>PostgreSQL · refreshes every 5 s · newest rows first (up to 500)</p>
</header>
<nav aria-label="Tables">${nav}</nav>
<main><div class="wrap">
  <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
</div></main>
<footer>Password hashes are truncated; plaintext passwords are never stored.</footer>
</body></html>`;
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------
createServer(async (req, res) => {
  if (req.method !== 'GET') {
    res.writeHead(405, { 'Content-Type': 'text/plain' }).end('Method Not Allowed');
    return;
  }
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/') {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  try {
    const html = await buildPage(url.searchParams.get('table') || '');
    res.writeHead(200, {
      'Content-Type':           'text/html; charset=utf-8',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control':          'no-store',
    }).end(html);
  } catch (error) {
    console.error('[db-browser]', error);
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end('Could not read the database.');
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`[db-browser] Read-only viewer at http://localhost:${PORT}`);
  console.log('[db-browser] Database: PostgreSQL (DATABASE_URL)');
});
