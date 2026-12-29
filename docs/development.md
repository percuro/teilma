# Development

```
backend/          FastAPI, SQLAlchemy 2, Alembic, unittest   (Python 3.13)
frontend/         React 19, TypeScript, Vite, TanStack Query, Vitest
e2e/              Playwright end-to-end tests against a running instance
brand.json        product name, read by the interface, the server and the tests
currencies.json   currencies and their decimals, read by the interface and the server
Dockerfile        single image: builds the frontend, serves it and the API (/api) with uvicorn
```

| Where | What |
|---|---|
| `backend/app/services/access.py` | `GroupContext`: the logged-in person in one group; every route of a group starts from it |
| `backend/app/errors.py` | `AppError`: every intended error has a stable `code` and `params` |
| `backend/app/services/money.py`, `frontend/src/lib/split.ts` | How an amount is divided: the server decides, the web app shows the same before anything is sent (see [calculation.md](calculation.md)) |
| `backend/app/services/entry_service.py`, `audit_service.py` | Expenses and payments, and the history of a group |
| `backend/app/services/balance_service.py`, `settle.py` | Balances, and who pays whom |
| `backend/app/services/recurring_service.py`, `schedule.py` | Recurring expenses and their dates |
| `backend/app/services/rate_service.py` | Reference rates of the European Central Bank |
| `backend/app/services/payout_service.py`, `bank.py`, `secret_box.py` | Payment details, stored encrypted; GiroCode and PayPal.me link |
| `backend/app/services/receipt_service.py`, `receipt_store.py`, `receipt_image.py` | Receipt photos: rules, files on disk, check of the format |
| `backend/app/services/notification_service.py`, `push.py` | Who is told what, and Web Push |
| `backend/app/services/token_service.py`, `backend/app/api/routers/keys.py` | [Keys for other apps](api.md) |
| `backend/app/web.py` | The app as it is served, with its rounds in the background (recurring expenses, rates, leftover files, unused accounts) |
| `frontend/src/lib/money.ts` | Amounts as people type them |
| `frontend/src/lib/outbox.ts` | The queue of actions kept on the device until the server can be reached |
| `frontend/src/i18n/de.ts`, `en.ts` | All interface texts, including those for error codes |
| `frontend/src/lib/format.ts` | Formatting by language |
| `frontend/src/styles/`, `frontend/src/components/Icons.tsx` | Styles in five layers and the icon set (see [design-language.md](design-language.md)) |
| `frontend/src/app/icon.svg` | App icon; `node scripts/icons.mjs` in `frontend/` writes the files in `public/` (needs `rsvg-convert`) |

About `brand.json`, see [renaming.md](renaming.md).

## Backend

```bash
python3.13 -m venv .venv && .venv/bin/pip install -r backend/requirements-dev.txt
cd backend
export DATABASE_URL=sqlite:///./app.db PUBLIC_URL=http://localhost:5173 DEFAULT_TIMEZONE=Europe/Berlin
export SECRETS_KEY=$(openssl rand -base64 32 | tr '+/' '-_')
../.venv/bin/alembic upgrade head
../.venv/bin/uvicorn app.web:application --reload --port 8000   # prints a setup token
```

Receipt photos then go to `receipts/` next to the database. Payment details entered with one `SECRETS_KEY` cannot be read with another, so keep the value if you keep the database. The server asks the European Central Bank for exchange rates; `EXCHANGE_RATES=off` stops that.

Set `API_DOCS=true` to get the OpenAPI documentation at `http://localhost:8000/api/docs`. To try e-mail without a mail server, set `MAIL_FROM=App <noreply@example.org>` and `MAIL_DIR=/tmp/mail`: every mail lands there as an `.eml` file.

Tests and checks:

```bash
scripts/test.sh                          # every module; scripts/test.sh entries accounts for some
../.venv/bin/ruff check . && ../.venv/bin/ruff format --check .
```

Cases in `backend/tests/fixtures/`:

| File | What |
|---|---|
| `split_cases.json` | Dividing an amount; checked by the backend and by `frontend/src/lib/split.test.ts` |
| `settle_cases.json` | Who pays whom |
| `schedule_cases.json` | The dates of a recurring expense |
| `rate_cases.json` | Which exchange rate counts |
| `openapi-1.0.json` | The stable part of the API (see [api.md](api.md)); `tests/test_api_contract.py` compares against it |

`python scripts/openapi_stable.py > tests/fixtures/openapi-1.0.json` writes the last one. It may be rewritten until 1.0.0 is published; after that it changes only when the API is changed on purpose in a major release.

Database changes: edit the models in `app/models/`, then `../.venv/bin/alembic revision --autogenerate -m "…"` and review the generated file in `alembic/versions/`. `../.venv/bin/alembic check` says whether the migrations match the models.

## Frontend

```bash
cd frontend
npm ci
npm run dev      # http://localhost:5173, proxies /api to the backend on :8000
npm test         # Vitest
npm run lint
npm run build
npm run check:bundle   # size budget of the app start (after the build)
```

`PUBLIC_URL` must be the address in the browser (`http://localhost:5173` with the Vite dev server), otherwise changes are rejected by the CSRF protection.

## End-to-end tests

Against the built image:

```bash
docker build -t app:dev .
docker run -d --name app-e2e -p 8000:8000 -e PUBLIC_URL=http://localhost:8000 \
  -e SECRETS_KEY=$(openssl rand -base64 32 | tr '+/' '-_') -e EXCHANGE_RATES=off app:dev
export E2E_SETUP_TOKEN=$(docker logs app-e2e 2>&1 | grep -E '^    [A-Za-z0-9_-]{20,}$' | tail -1 | tr -d ' ')
cd e2e && npm ci && npx playwright install chromium webkit
E2E_BASE_URL=http://localhost:8000 npx playwright test
```

The mail tests need an instance that writes its mails to a directory the tests can read: start the container with `-e "MAIL_FROM=App <noreply@example.org>" -e MAIL_DIR=/mail -v /tmp/mail:/mail` (the directory writable for the container, e.g. `mkdir -m 777 /tmp/mail`) and set `E2E_MAIL_DIR=/tmp/mail`. Without it they are skipped. The same goes for push notifications: `-e PUSH_DIR=/push -v /tmp/push:/push` and `E2E_PUSH_DIR=/tmp/push`.

The tests of the login through a provider (`oidc.spec.ts`) need Dex next to the instance, both on the host network so browser and backend reach the issuer at the same address:

```bash
docker run -d --name dex --network host -v "$PWD/e2e/oidc/dex.yaml:/etc/dex/config.yaml:ro" \
  ghcr.io/dexidp/dex:v2.46.1 dex serve /etc/dex/config.yaml
docker run -d --name app-e2e --network host -e PUBLIC_URL=http://localhost:8000 -e REGISTRATION=open \
  -e SECRETS_KEY=$(openssl rand -base64 32 | tr '+/' '-_') -e EXCHANGE_RATES=off \
  -e TERMS_URL=https://example.org/terms -e OIDC_ISSUER=http://localhost:5556/dex -e OIDC_CLIENT_ID=app \
  -e OIDC_CLIENT_SECRET=app-e2e-secret -e OIDC_LABEL=Dex app:dev
E2E_OIDC=1 E2E_BASE_URL=http://localhost:8000 npx playwright test
```

Without `E2E_OIDC=1` they are skipped. The backend unit tests use an in-process fake provider (`backend/tests/oidc_fake.py`).

Accessibility: the end-to-end tests scan pages and dialogs with axe (WCAG 2.2 AA); see [Accessibility](accessibility.md).

## All of it locally

`e2e/local.sh` builds the image, starts several instances with Dex on the host network, and runs both browser projects against them: Chromium directly, WebKit inside the Playwright container (so it also works where WebKit cannot start on the host). It uses Podman, or Docker with `ENGINE=docker`; its options are at the top of the script. Run it before opening a pull request. CI (`.github/workflows/ci.yml`) runs the same script with Chromium for every pull request; WebKit runs on a maintainer's machine before a release.

Without Docker, run `uvicorn app.web:application` with `FRONTEND_DIST=../frontend/dist` (after `npm run build`) and a fresh database instead. The first run creates the account through the setup page; later runs log in (`E2E_USERNAME`/`E2E_PASSWORD`, defaults in `e2e/global-setup.ts`). Every test creates its own group, so tests do not depend on each other.

## Conventions

- English for code, comments, docs and commit messages.
- Interface texts live in `frontend/src/i18n/de.ts` (the reference) and `en.ts`; TypeScript and `i18n.test.ts` report missing keys. No text in components.
- Errors the API raises on purpose use `AppError(status, code, english_message, **params)`. Add a text for every new code to both language files.
- Formatting goes through `useFormat()` (by language), never through hard-coded locales.
- Amounts are whole numbers in the smallest unit of their currency; no floating point.
- Every route with an ID in its path must be listed in `backend/tests/test_isolation.py`, and every table with a `group_id` must be emptied by `group_service.delete_group_data`; the tests fail otherwise.
- "Today" comes from the group's time zone or `DEFAULT_TIMEZONE` through the `Clock` dependency (`app/api/dependencies/clock.py`), never from the server clock. Tests replace it with `FixedClock`.
