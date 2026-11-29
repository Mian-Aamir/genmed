# GenMed backend (postgres-migration branch)

Express 5 + **PostgreSQL 17** (`pg` pool) + JWT. Serves the existing React frontend
in `../frontend` and replaces the in-memory mock data from Activities 1–5.

| Part | Owner | Files |
| --- | --- | --- |
| Shared foundation: server, database, config, errors, JWT middleware | Both members | `src/app.js`, `src/server.js`, `src/db.js`, `src/config.js`, `src/errors.js`, `src/middleware/auth.js`, `database/schema.sql` |
| **Module 1**: authentication and medicine review requests | Muhammad Aamir (23F-3073) | `src/routes/auth.js`, `src/routes/reviews.js`, `tests/auth.test.mjs`, `tests/reviews.test.mjs` |
| **Module 2**: submit, view and track medicine requests | Ammar Ahmad (23P-3071) | `src/routes/requests.js`, `tests/requests.test.mjs` |
| Server-side validation (shared by both modules) | Both members | `src/validation.js` |

## Prerequisites

- **Node.js 22.13+**
- **PostgreSQL 17** running on localhost:5432
  - Create two databases: `genmed` (production) and `genmed_test` (automated tests)

```powershell
# Windows – add PostgreSQL bin to PATH first if needed
$env:PATH += ";D:\PostgreSQL\17\bin"
# Then create the databases (replace 'yourpassword' with your postgres password):
psql -U postgres -h localhost -c "CREATE DATABASE genmed;"
psql -U postgres -h localhost -c "CREATE DATABASE genmed_test;"
```

Alternatively, run the helper script after setting up `.env` (see below):

```powershell
node --env-file-if-exists=.env src/scripts/createTestDb.js
```

## Run it

```powershell
# Terminal 1: backend on http://localhost:4000
cd backend
npm install
copy .env.example .env     # then edit: set JWT_SECRET, DOCTOR_*, DATABASE_URL, TEST_DATABASE_URL
npm run db:reset            # applies schema.sql and seeds medicines into the genmed DB
npm start                   # or: npm run dev  (restarts on file change)

# Terminal 2: frontend on http://localhost:5173 (Vite proxies /api to the backend)
cd frontend
npm install
npm run dev
```

If `JWT_SECRET` is missing, the server generates a random one for that run and prints a
warning. Logins stop working after a restart.

`npm test` runs **38 API tests** against `genmed_test` (TEST_DATABASE_URL). Each test file
resets and re-seeds the test database automatically; no manual setup needed.

## Accounts

A new database contains **no accounts and no sample records**, only the medicine catalogue.

- **Patients register themselves** on the website: open `/register`, or click **Register**
  in the navigation bar or **Create an account** on the login page.
- **The doctor account is provisioned by the administrator.** Set `DOCTOR_NAME`,
  `DOCTOR_EMAIL` and `DOCTOR_PASSWORD` in `.env` and restart; the server creates the account
  if that email does not exist yet. Public sign-up can never create a doctor.

Passwords must be 8–128 characters with an uppercase letter, a lowercase letter and a
number, and must not contain the email local-part. The same rules are checked in the
browser and on the server. Only bcrypt hashes (cost 12) are stored.

## Database

Schema: `database/schema.sql`. Four tables:

| Table | Notes |
|---|---|
| `users` | name, unique case-insensitive email (index on `lower(email)`), bcrypt hash, role `patient`/`doctor` |
| `medicines` | sample catalogue; seeded by `src/db.js:seedMedicines()` |
| `review_requests` | Module 1. Status `pending/reviewed/discussion`, internal note, reviewed_by |
| `medicine_requests` | Module 2. Identity starts at 1001 → public refs `GM-1001, GM-1002, …`. Status `Pending/Approved/Dispatched/Delivered` |

Recreate the production database at any time with `npm run db:reset`.

## API endpoints

All responses are JSON: `{ ok: true, ... }` on success and `{ ok: false, message, errors? }` on failure.
"Auth" means the request needs an `Authorization: Bearer <JWT>` header.

| Method | Path | Auth / role | Module | Description |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | none | shared | Server and database status |
| GET | `/api/medicines` | none | shared | Sample medicine catalogue |
| POST | `/api/auth/register` | none | 1 | `{ name, email, password }` → 201 `{ token, user }`. Always **patient** |
| POST | `/api/auth/login` | none | 1 | `{ email, password }` → `{ token, user }`. 429 after 5 failures (30 s lock) |
| GET | `/api/auth/me` | any role | 1 | The user behind the token |
| GET | `/api/reviews` | patient, doctor | 1 | Patient: own requests only. Doctor: all with masked email and internal notes |
| POST | `/api/reviews` | **patient** | 1 | `{ medicineId }` → 201 |
| PATCH | `/api/reviews/:id` | **doctor** | 1 | `{ decision: reviewed\|discussion, note }` |
| GET | `/api/requests` | patient, doctor | 2 | Patient: own requests newest-first. Doctor: all |
| GET | `/api/requests/:reference` | patient, doctor | 2 | e.g. `GM-1002`. Another patient's reference → 404 |
| POST | `/api/requests` | **patient** | 2 | `{ medicine, category, quantity, notes }` → 201 `{ request }` |
| PATCH | `/api/requests/:reference/status` | **doctor** | 2 | `{ status }` |

## Development tools

```powershell
npm run db:reset   # Drop schema, recreate, seed medicines + doctor account
npm run db:show    # Print all table contents to the terminal
npm run db:browse  # Read-only HTML viewer at http://localhost:4001
npm test           # 38 API tests against genmed_test (auto-resets before each file)
```

## Security controls (Activity 6 Tasks 4–5)

- **Password hashing:** bcrypt cost 12. Unknown emails take the same time as wrong passwords
  (constant-time `bcrypt.compare` against a dummy hash).
- **JWT:** HS256, pins the algorithm, checks `iss`, `aud` and `exp`. Missing, malformed,
  modified and expired tokens all get 401. The user is re-loaded from the DB on every request.
- **Secret handling:** `JWT_SECRET` from `.env`, which is in `.gitignore`. No hardcoded fallback.
- **Role-based authorization:** `requireRole()` protects every mutation. Patients cannot
  record decisions or change status; doctors cannot submit patient requests.
- **Ownership:** patient queries are scoped by the user id from the token, never from the body.
- **SQL injection:** every query uses `$1, $2, …` placeholders (pg parameterised queries).
  User input is never concatenated into SQL.
- **Safe errors:** one generic 500 message. Stack traces and PostgreSQL error details go
  only to the server log. `X-Powered-By` removed.
- **Other hardening:** 10 KB body limit, `nosniff`, `X-Frame-Options: DENY`, CSP,
  `Cache-Control: no-store`, localhost-only listener, CORS limited to Vite dev origin,
  rate limiting on login (per email+IP) and registration (per IP).

### Known limitations (classroom scope)

- JWTs are stateless; logout discards the token in the browser but a copied token stays
  valid until expiry (1 hour).
- Throttle state is in memory and resets on restart.
- Registration tells the user when an email is already registered (friendlier but leaks
  whether an email has an account).
- No email verification or password reset.
- The supporting document from Activity 5 is still validated only in the browser.

## Admin and Pharma company modules

**Roles:** `patient` (self sign-up), `company` (pharma company, self sign-up, works only after admin approval), `doctor` (one account from `.env` at startup), `admin` (created from `.env` with `npm run admin:create`). Doctor and admin can never be created through the website.

**Create the admin:** add `ADMIN_NAME`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` to `.env`, then run `npm run admin:create`. Put a value in double quotes if it contains `#` or spaces, and the password must not contain the email name. The command prints only the email.

**One public search:** `GET /api/medicines` returns the GenMed catalogue (sample data and admin-added medicines) plus the medicines of approved pharma companies, cheapest first. The frontend groups them by formula, strength, form and pack, and highlights the cheapest option.

| Method | Path | Auth / role | Description |
|---|---|---|---|
| POST | `/api/auth/register/company` | none | Pharma company sign-up. Creates status `pending`; no token |
| GET | `/api/medicines` | none | The one public medicine search (cheapest first) |
| GET | `/api/admin/overview` | admin | Counts: patients, companies, company medicines, doctor confirmations |
| GET / PATCH | `/api/admin/companies[/:id]` | admin | List by status; `{action: approve\|reject\|suspend\|reactivate, reason?}` |
| GET / POST / PUT / DELETE | `/api/admin/medicines[/:id]` | admin | Catalogue CRUD (delete is soft; `POST /:id/restore`) |
| POST | `/api/admin/medicines/import/preview`, `/import` | admin | CSV price list `{ csv }` (needs a Manufacturer column) |
| GET | `/api/admin/logs` | admin | Audit log; filters `action, user, from, to, page, pageSize` |
| GET | `/api/company/me` | approved company | Own company profile |
| GET / POST / PUT / DELETE | `/api/company/medicines[/:id]` | approved company | Own medicines (manufacturer = the company's name) |
| POST | `/api/company/medicines/import/preview`, `/import` | approved company | CSV price list `{ csv }`: preview first, then import |

**CSV price list:** a header row, then one medicine per row. The columns are Brand, Formula, Strength, Form, Pack and Price; the admin's file also needs Manufacturer. Common titles such as "Generic Name", "Pack Size" and "MRP" are recognised. Prices are whole rupees ("Rs 1,250" works). The limits are 1 MB and 1000 rows. Re-uploading a list updates prices instead of creating duplicates.

**Security summary:**
- Role checks on every router.
- `requireApprovedCompany` re-reads the company status on every request, so a suspended company is locked out at once and its medicines leave the search.
- Every company query is filtered by the company's own id (IDOR protection); other companies' medicines return 404.
- The manufacturer of a company medicine is always the company's own name.
- Imports are parsed and validated on the server twice (at preview and again at import); the preview is never trusted.
- Only the import endpoints accept a 1 MB body; all others keep a 10 KB limit.
- Companies never receive patient data, and the audit log never stores passwords or tokens.