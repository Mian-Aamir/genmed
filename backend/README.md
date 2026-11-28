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
