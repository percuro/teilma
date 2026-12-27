# Development

```
backend/    FastAPI, SQLAlchemy 2, Alembic, unittest   (Python 3.13)
frontend/   React 19, TypeScript, Vite, TanStack Query, Vitest
e2e/        Playwright end-to-end tests against a running instance
Dockerfile  single image: builds the frontend, serves it and the API (/api) with uvicorn
```

| Where | What |
|---|---|
| `backend/app/services/access.py` | `GroupContext`: the logged-in person in one household; every route of a household starts from it |
| `backend/app/errors.py` | `AppError`: every intended error has a stable `code` and `params` |
| `backend/app/services/recurrence.py`, `frontend/src/lib/recurrence.ts` | When a task is due: the same rules twice, checked against `backend/tests/fixtures/recurrence_cases.json` (see [recurrence.md](recurrence.md)) |
| `frontend/src/lib/outbox.ts` | The queue that keeps ticking off working offline |
| `frontend/src/i18n/de.ts`, `en.ts` | All interface texts, including those for error codes |
| `frontend/src/lib/format.ts` | Formatting by language |
| `brand.json` | Product name, read by the interface, the server and the tests (see [renaming.md](renaming.md)) |
| `frontend/src/styles/`, `frontend/src/components/Icons.tsx` | Styles in five layers and the icon set (see [design-language.md](design-language.md)) |
| `frontend/src/app/icon.svg` | App icon; `node scripts/icons.mjs` in `frontend/` writes the files in `public/` (needs `rsvg-convert`) |

A household is a `Group` in the code and `/groups` in the API; the interface says household.

## Backend

```bash
python3.13 -m venv .venv && .venv/bin/pip install -r backend/requirements-dev.txt
cd backend
export DATABASE_URL=sqlite:///./app.db PUBLIC_URL=http://localhost:5173 DEFAULT_TIMEZONE=Europe/Berlin
../.venv/bin/alembic upgrade head
../.venv/bin/uvicorn app.web:application --reload --port 8000   # prints a setup token
```

Set `API_DOCS=true` to get the OpenAPI documentation at `http://localhost:8000/api/docs`. To try e-mail without a mail server, set `MAIL_FROM=App <noreply@example.org>` and `MAIL_DIR=/tmp/mail`: every mail lands there as an `.eml` file.

Tests and checks:

```bash
../.venv/bin/python -m unittest discover -s tests -v
../.venv/bin/ruff check . && ../.venv/bin/ruff format --check .
```

How fast the pages load with a large household (300 tasks in 8 lists, 4 people, about 600 entries in the log) is measured by hand, before and after a change to the queries:

```bash
../.venv/bin/python -m tests.bench          # --small for a tenth of it
```

It fills a household through the API into an SQLite file with the app's pragmas and times every GET a page makes. The board (Today and the lists) has a budget of 100 ms for the median; the exit code is 1 above it. On the author's laptop the board takes about 16 ms and answers with 130 kB.

Database changes: edit the models in `app/models/`, then `../.venv/bin/alembic revision --autogenerate -m "…"` and review the generated file in `alembic/versions/`. CI checks that the migrations match the models (`alembic check`).

## Frontend

```bash
cd frontend
npm ci
npm run dev      # http://localhost:5173, proxies /api to the backend on :8000
npm test         # Vitest
npm run lint
npm run build
npm run check:bundle   # size budget of the app start (after the build; also in CI)
```

`PUBLIC_URL` must be the address in the browser (`http://localhost:5173` with the Vite dev server), otherwise changes are rejected by the CSRF protection.

## End-to-end tests

Against the built image (like CI):

```bash
docker build -t app:dev .
docker run -d --name app-e2e -p 8000:8000 -e PUBLIC_URL=http://localhost:8000 app:dev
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
  -e TERMS_URL=https://example.org/terms -e OIDC_ISSUER=http://localhost:5556/dex -e OIDC_CLIENT_ID=app \
  -e OIDC_CLIENT_SECRET=app-e2e-secret -e OIDC_LABEL=Dex app:dev
E2E_OIDC=1 E2E_BASE_URL=http://localhost:8000 npx playwright test
```

Without `E2E_OIDC=1` they are skipped. The backend unit tests use an in-process fake provider (`backend/tests/oidc_fake.py`).

What the specs in `e2e/tests/` cover:

| Spec | What |
|---|---|
| `tasks`, `today` | ticking off, undo, skip, postpone, done on an earlier day, a list and the task's page, ticks made without a connection, two devices ticking the same task |
| `week` | the week day by day with the later dates of what repeats, and the suggestions for a new household or an empty list |
| `everyday` | the line on Today, the sheet a tap on a task opens, done today and taking it back, the parts of a list, the search, a copy of a task |
| `recurrence` | the sheet says the rule in words, and its preview shows the dates the server then stores |
| `rotation` | taking turns: the order, someone else doing it, a member who left |
| `placeholders` | a child without an account, ticked off for them, taking the place over with a personal link |
| `distribution` | who did what, by list, period and person |
| `push`, `mail` | messages, against an instance that writes them to a directory (see below) |
| `accounts`, `settings`, `oidc`, `offline` | accounts and households, the sheets of the settings and their addresses, login through a provider, starting without a connection |
| `design`, `accessibility` | axe on every page and dialog, 320 px, focus and titles |

Accessibility: `design.spec.ts` and `accessibility.spec.ts` scan pages and dialogs with axe (WCAG 2.2 AA); see [Accessibility](accessibility.md).

## All of it locally

`e2e/local.sh` builds the image, starts it with Dex on the host network, and runs both browser projects against it: Chromium directly, WebKit inside the Playwright container (so it also works where WebKit cannot start on the host). It uses Podman, or Docker with `ENGINE=docker`. Run it before opening a pull request; CI runs the same tests.

Without Docker, run `uvicorn app.web:application` with `FRONTEND_DIST=../frontend/dist` (after `npm run build`) and a fresh database instead. The first run creates the account through the setup page; later runs log in (`E2E_USERNAME`/`E2E_PASSWORD`, defaults in `e2e/global-setup.ts`). Every test creates its own group, so tests do not depend on each other.

### Upgrade test

From the second release on, `e2e/upgrade/` starts an earlier release, creates data through its API, then starts the image of the working tree on the same volume; every row must be unchanged. Until then `backend/tests/test_migrations.py` does the same for the migrations alone.

## Conventions

- English for code, comments, docs and commit messages.
- Interface texts live in `frontend/src/i18n/de.ts` (the reference) and `en.ts`; TypeScript and `i18n.test.ts` report missing keys. No text in components.
- Errors the API raises on purpose use `AppError(status, code, english_message, **params)`. Add a text for every new code to both language files.
- Formatting goes through `useFormat()` (by language), never through hard-coded locales.
- Every route with an ID in its path must be listed in `backend/tests/test_isolation.py`, and every table with a `group_id` must be emptied by `group_service.delete_group_data`; the tests fail otherwise.
- "Today" comes from the group's time zone or `DEFAULT_TIMEZONE` through the `Clock` dependency (`app/api/dependencies/clock.py`), never from the server clock. Tests replace it with `FixedClock`.
