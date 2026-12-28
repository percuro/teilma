# Configuration

All settings are environment variables (for Docker Compose: the `.env` file next to `compose.yaml`). Only `PUBLIC_URL` and `SECRETS_KEY` are required.

An empty variable means its default. Switches take `true`/`false`, `on`/`off`, `yes`/`no` or `1`/`0`; numbers are whole numbers above 0. Any other value stops the start with a message naming the variable (see `docker compose logs app`), so a typo never turns a protection off silently.

| Variable | Default | Description |
|---|---|---|
| `PUBLIC_URL` | – (required) | Address users open, e.g. `https://split.example.org`. Must not contain a path. It is the only origin allowed to make changes (CSRF protection), it decides whether cookies are `Secure`, and invitation links are built from it. |
| `SECRETS_KEY` | – (required) | Encrypts the payment details (IBAN, account holder, PayPal.me name) in the database: 32 random bytes in url-safe base64, created with `openssl rand -base64 32 \| tr '+/' '-_'`. Keep a copy apart from the backup: with another key, everybody has to enter their payment details again; everything else stays readable. |
| `SECRETS_KEY_FILE` | – | Read `SECRETS_KEY` from a file instead (e.g. a Docker secret); wins over `SECRETS_KEY`. The container user (10001) must be able to read it. |
| `DEFAULT_TIMEZONE` | `UTC` | Default IANA time zone that defines "today"; each group can set its own (the latest date an entry may have, when a recurring expense is due), e.g. `Europe/Berlin` or `America/New_York`. The server clock (usually UTC in containers) is never used for this. |
| `DATABASE_URL` | `sqlite:////data/app.db` | SQLite database file. Keep it on the `/data` volume. Other databases are not supported. |
| `SESSION_IDLE_MINUTES` | `43200` (30 days) | A login expires after this much inactivity. Long on purpose: the home-screen web app on iOS has its own cookie storage, and frequent logins would get in the way of entering an expense in passing. |
| `SESSION_ABSOLUTE_HOURS` | `2160` (90 days) | Maximum lifetime of a login. |
| `COOKIE_SECURE` | on for an `https://` `PUBLIC_URL` | Override only for special setups. |
| `COOKIE_SAMESITE` | `lax` | `lax`, `strict` or `none`. |
| `CSRF_PROTECTION` | `true` | Only disable for local experiments. |
| `CORS_ORIGINS` | – | Additional origins allowed to make changes, comma-separated. Rarely needed. |
| `FORWARDED_ALLOW_IPS` | `*` | Proxies whose `X-Forwarded-For`/`-Proto` headers are trusted. `*` is fine when the container port is only reachable through your reverse proxy (as in the provided `compose.yaml`). If the port is exposed, set it to your proxy's address. The login rate limit relies on the client address. |
| `REGISTRATION` | `invite` | `invite`: accounts only through invitation links (from a group admin, or from an instance admin on the administration page). `open`: anyone can register at `/register`; only possible after the first-run setup. Registrations are limited to 5 per IP address and hour. |
| `SECURITY_LOG_DAYS` | `180` | How long the [security log](self-hosting.md#security-log) keeps an entry. |
| `INVITE_EXPIRY_DAYS` | `7` | How long invitation links stay valid. Password-reset links from an admin are valid for 24 hours, those requested by mail for 1 hour. |
| `IMPRINT_URL`, `PRIVACY_URL`, `TERMS_URL` | – | Links to the operator's imprint, privacy policy and terms of use, shown on the login, registration, invitation and profile pages. With `TERMS_URL` and open registration, new accounts must accept the terms. The texts themselves are yours to write and host. |
| `VORZIMMA_URL` | – | The overview of the home apps (vorzimma), e.g. `https://home.example.org`. A tab that vorzimma opened shows a link back to it in the top bar; see [Opened from another app](oidc.md#opened-from-another-app-viaprovider). vorzimma can then also be [connected](api.md#connecting-vorzimma) with a tap; the key only ever goes to this address. |
| `OIDC_ISSUER` | – (off) | Login through your own OpenID Connect provider (Authelia, Authentik, Pocket ID, Keycloak, …), in addition to passwords or instead of them. With `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (or `OIDC_CLIENT_SECRET_FILE`), `OIDC_SCOPES`, `OIDC_LABEL` and `OIDC_AUTO_CREATE`; see [Login through your own provider](oidc.md). |
| `PASSWORD_LOGIN` | `on` | `off`: no passwords; accounts log in, register and are set up only through the provider. Needs `OIDC_ISSUER`. |
| `MAIL_FROM` | – | Sender of e-mails, e.g. `teilma <noreply@example.org>`. E-mail is optional and off unless `MAIL_FROM` and `SMTP_HOST` are set; see [E-mail](#e-mail). |
| `SMTP_HOST` | – | Mail server that accepts the mails for delivery (your provider's SMTP relay). |
| `SMTP_PORT` | `587` (`465` with `tls`, `25` with `none`) | Port of the mail server. |
| `SMTP_SECURITY` | `starttls` | `starttls` (port 587), `tls` (implicit TLS, port 465) or `none` (only for a relay on the same host). |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | – | Login at the mail server, if it needs one. |
| `SMTP_PASSWORD_FILE` | – | Read the password from a file instead (e.g. a Docker secret); wins over `SMTP_PASSWORD`. |
| `MAIL_DIR` | – | Development and tests: write each mail as an `.eml` file into this directory instead of sending it. |
| `PUSH` | on | Notifications by Web Push; `off` switches them off. Needs no account anywhere; see [Web Push](#web-push). |
| `VAPID_SUBJECT` | `PUBLIC_URL` | How push services can reach you: `mailto:ops@example.org` or an `https://` address. Apple refuses `http://` subjects. |
| `VAPID_PRIVATE_KEY_FILE` | – | Your own VAPID key (PEM, EC P-256). Unset: generated on first use and kept in the database. |
| `PUSH_ALLOWED_HOSTS` | – | Further push service hosts, comma-separated, besides those of Google, Mozilla, Apple and Microsoft. |
| `PUSH_DIR` | – | Development and tests: write each notification as a `.json` file into this directory instead of sending it. |
| `MAX_GROUPS_PER_USER` | unlimited | Groups per account (creating and joining). Empty or `0` = unlimited. |
| `MAX_MEMBERS_PER_GROUP` | unlimited | Active members per group. Empty or `0` = unlimited. |
| `EXCHANGE_RATES` | `on` | Fetch the reference rates of the European Central Bank for expenses in other currencies. The server asks `www.ecb.europa.eu` every few hours until it has the day's rates. `off`: no requests; rates are entered by hand. See [calculation.md](calculation.md). |
| `RECEIPTS` | `on` | Photos of receipts; `off`: none can be added or seen, and nothing is stored. |
| `RECEIPTS_DIR` | `receipts` next to the database (`/data/receipts` in the image) | Where the photos are stored. Keep it on a volume and back it up; see [Backup and restore](self-hosting.md#backup-and-restore). |
| `MAX_RECEIPT_KB` | `3072` | Largest photo accepted, in KB (at least 100). An entry holds at most 5 photos. |
| `MAX_RECEIPT_MB_PER_GROUP` | unlimited | Space for the photos of one group, in MB. Empty or `0` = unlimited. |
| `INACTIVE_DELETE_MONTHS` | – (never) | Delete accounts that have not been used for this many months (at least 3), after a warning; see [Deleting unused accounts](#deleting-unused-accounts). |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, `ERROR`. |
| `API_DOCS` | `false` | `true` serves the OpenAPI documentation at `/api/docs`. Meant for development. |
| `FRONTEND_DIST` | `/app/frontend` in the image | Directory with the built frontend. Unset: API only (development with Vite). |

## E-mail

Without e-mail everything works with links that admins copy and pass on. With `MAIL_FROM` and `SMTP_HOST` set:

- **Forgot password:** the login page offers a link by mail to the account's confirmed address (valid 1 hour; at most 3 mails per account and hour). The answer never reveals whether an account or address exists.
- **Addresses:** everyone can enter an address in the profile; it counts once the link in the confirmation mail is used. The previous address gets a notice when it is replaced. Other members never see addresses; instance admins do.
- **Links by mail:** group invitations, personal links for people without an account, invitations to the instance and password-reset links can also be sent by mail. Every account can send at most 20 such mails per hour.
- **Open registration** (`REGISTRATION=open`) then asks for an address and creates the account only when the link in the mail is used (valid 2 days). Registering with an address that already has an account sends that account a hint instead.

Mails are plain text in the recipient's language, sent after the response; a failure is logged without the address. Test the setup by requesting a confirmation link for your own address in the profile.

```env
MAIL_FROM=teilma <noreply@split.example.org>
SMTP_HOST=smtp.example.org
SMTP_USERNAME=noreply@split.example.org
SMTP_PASSWORD=…
```

## Web Push

Notifications work without configuration. On first use the instance creates a key pair (VAPID) and keeps it in the database, so it is part of every backup; a restored backup keeps the devices' subscriptions working. Losing the key only means everyone switches notifications on again.

- **What:** switched on and off per person in the profile. Messages go to the people who take part in an entry, except whoever just entered, changed or deleted it:
  - **expenses:** a new expense, with your share;
  - **changes:** an expense changed, deleted or brought back;
  - **payments:** a payment from or to you;
  - **recurring:** a recurring expense was entered by itself, or one is paused and needs someone (to everybody in the group).

  Someone in several groups is told which one. Members without an account never get a message. The profile can also send a test message. There are no reminders.
- **Where:** per device and login, switched on in the profile. Logging out ends it on that device. On iPhone and iPad (iOS 16.4 or later) only the app added to the home screen can receive notifications.
- **How:** messages are encrypted for the device and only go to the push services of the browsers (`fcm.googleapis.com`, `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`), never to an address a client hands in. The server needs outgoing HTTPS to them.
- **When:** right after the change; recurring expenses are checked once a minute inside the app. There is no separate worker or cron job.

## Deleting unused accounts

When you host teilma for others, personal data should not stay forever. With `INACTIVE_DELETE_MONTHS=24`, say, an account nobody has used for 24 months is deleted exactly as if its owner had deleted it: login, name and e-mail address go, what it entered stays under an anonymous name in groups that have other members, and groups without other members are deleted with everything in them.

- **Warning:** 30 days before, by e-mail to the account's confirmed address. Using the app in between cancels it (any request with a valid login counts). Accounts without an address (or without e-mail on the instance) are not warned but get the same 30 days after the moment they would have been, so switching the setting on never deletes anything on the same day.
- **Never deleted automatically:** instance admins, and accounts an admin deactivated (that is the admins' decision).
- **When:** a round runs inside the app once an hour (the first a few minutes after the start). The administration page shows *will be deleted on …* for warned accounts, and the profile tells people the rule.
- **Before switching it on:** `python -m app.cli.inactive --months 24` counts what would be warned and deleted, without changing anything; `--run` runs one round now.

Say in your privacy policy how long unused accounts are kept.

## Limits

- Run exactly **one** instance with **one** worker process. State such as the first-run setup token and the login rate limits lives in memory, and SQLite is not meant for several writers across containers. One instance easily serves many groups.
- The app must be served at the root of its own (sub)domain; serving under a path like `/costs` is not supported.
- A request body may be at most 1 MB and must come with a `Content-Length` (browsers, curl and reverse proxies send one). A larger body is refused with 413, one sent in chunks without a length with 411. The upload of a receipt photo may be as large as `MAX_RECEIPT_KB`.
