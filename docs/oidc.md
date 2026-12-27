# Login through your own provider (OpenID Connect)

teilma can let people log in through your own identity provider (Authelia, Authentik, Pocket ID, Keycloak, Zitadel, …) instead of, or in addition to, a teilma password. It is optional: without `OIDC_ISSUER` nothing changes.

- **Exactly one provider** per instance.
- **Accounts are linked by the provider's issuer and subject (`sub`), never by e-mail address.** An address that happens to match an existing account does not give access to it.
- **Roles stay in teilma.** The provider proves who someone is; instance admins and group admins are decided in teilma. Groups from the provider are not used.
- **Logging out of teilma does not log you out of the provider.**

## How it works

teilma uses the authorization code flow with PKCE (S256) and checks the result strictly:

- The discovery document's `issuer` must equal `OIDC_ISSUER` (a trailing slash does not matter).
- The ID token must be signed with an asymmetric key the provider publishes: RS\*, PS\*, ES\* or EdDSA. Tokens signed with HS256 (the client secret) or unsigned are refused.
- `iss`, `aud` (and `azp` with several audiences), `exp`, `iat` (60 s leeway), `nonce` and `sub` are checked. Claims from the userinfo endpoint are only used if they name the same subject.
- Every login is bound to the browser that started it (a short-lived cookie) and can be used once, within 10 minutes.

teilma reads `email`, `email_verified`, `preferred_username` and `name`: to show which provider account is linked, to suggest a username and a display name, and to give a **new** account the provider's address when the provider has confirmed it (`email_verified`) and no other account uses it. An existing account keeps managing its own address on the profile page.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `OIDC_ISSUER` | – (off) | The provider's issuer URL, e.g. `https://auth.example.org`. teilma reads `<issuer>/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | – | Required with `OIDC_ISSUER`. |
| `OIDC_CLIENT_SECRET` | – | For a confidential client (recommended). Empty: public client, PKCE only. |
| `OIDC_CLIENT_SECRET_FILE` | – | Read the secret from a file instead (e.g. a Docker secret); wins over `OIDC_CLIENT_SECRET`. |
| `OIDC_SCOPES` | `openid profile email` | Must contain `openid`. |
| `OIDC_LABEL` | – | Name on the buttons, e.g. `Authelia` → "Log in with Authelia". Empty: "Log in with single sign-on". |
| `OIDC_AUTO_CREATE` | `off` | `on`: anyone who can log in at the provider gets an account (role user) on their first login. Use it when the provider already decides who may use teilma (e.g. a group restriction on the client). Not together with `TERMS_URL`, see below. |
| `PASSWORD_LOGIN` | `on` | `off`: no passwords at all. Login, registration, invitations and the first-run setup work only through the provider. Needs `OIDC_ISSUER`. |

**Redirect URI** to register at the provider: `https://<your PUBLIC_URL>/api/v1/auth/oidc/callback`

**Client settings at the provider:** authorization code flow, PKCE S256, token endpoint authentication `client_secret_basic` (or `client_secret_post`, or `none` for a public client), scopes `openid profile email`, ID tokens signed with RS256 or another asymmetric algorithm.

teilma does not contact the provider at startup; it starts even while the provider is down. If the provider uses a certificate from your own CA, mount the CA file into the container and set `SSL_CERT_FILE=/path/to/ca.pem`.

## Who gets an account

There are five ways to an account that logs in through the provider:

1. **Invitation.** Both kinds of link work: an invitation into a group and an instance invitation. The person enters a name and username and clicks "Continue with …". The link is used up only when the login succeeds.
2. **Registration** with `REGISTRATION=open`: the registration page offers "Register with …". The username is optional (teilma suggests one from the provider). With `TERMS_URL`, the terms have to be accepted first, as with a password. The account exists right away; no confirmation mail is needed, because the provider vouches for the person.
3. **Linking an existing account.** Profile → *Login with …* → "Link with …", confirmed with the teilma password. Afterwards both ways work.
4. **First-run setup.** The setup page offers "Continue with …"; the first admin account is then linked to the provider. With `PASSWORD_LOGIN=off` this is the only way.
5. **Automatically** with `OIDC_AUTO_CREATE=on`. The username comes from `preferred_username` or the e-mail address (a number is added if it is taken). teilma refuses to start with `OIDC_AUTO_CREATE=on` and `TERMS_URL` together: an account created on its first login never accepts the terms. On a public instance with terms, use `REGISTRATION=open` instead.

**Accounts without a password** (created through the provider) confirm sensitive changes, such as changing the e-mail address or the payment details, deleting the account or setting a password, with a login at the provider that is at most 10 minutes old. When it is older, teilma shows "Confirm with …": the provider is asked for a fresh login (`prompt=login`) and teilma checks `auth_time`. They can set a password on the profile page later while `PASSWORD_LOGIN=on`.

**Only the provider, as protection.** Logging in through the provider adds nothing while the password still opens the account: whoever wants in takes the weaker way. With a provider that uses passkeys or two factors (Pocket ID, Authelia with 2FA, …), people can therefore give up their password: profile → *Password* → *Remove password*. It needs a login at the provider that is at most 10 minutes old (which also shows that the link works right now), and logs out the other devices. Afterwards:

- the password no longer works, and the account cannot remove its link;
- "Forgot password" by mail no longer applies to it, so a mailbox is no way around the provider;
- if the passkey is lost, an instance admin creates a password-reset link (administration → the account); with it the person sets a password or links again;
- the account can set a password again on the profile page at any time.

For a whole instance, `PASSWORD_LOGIN=off` does the same for everybody at once.

**Unlinking.** People can remove the link themselves only while a password remains. Instance admins can remove an account's link (administration → the account → *Remove link*); this logs the account out everywhere. Then create a password-reset link: with it the person sets a password, or links a provider account again ("Link with …").

**Changing `OIDC_ISSUER`** to another provider makes all existing links useless: the subjects belong to the old issuer. Link the accounts again (each person on the profile page, or with password-reset links).

**Locked out with `PASSWORD_LOGIN=off`** (provider gone)? Set `PASSWORD_LOGIN=on`, restart, and give the admin a password with `docker compose exec app python -m app.cli.create_user <name> --reset-password`.

## Provider examples

The examples assume teilma at `https://split.example.org`. The end-to-end tests run against Dex (`e2e/oidc/dex.yaml`).

### Authelia

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: 'teilma'
        client_name: 'teilma'
        # authelia crypto hash generate pbkdf2 --variant sha512 --random --random.length 32
        client_secret: '$pbkdf2-sha512$310000$…'
        public: false
        authorization_policy: 'one_factor'   # or two_factor
        require_pkce: true
        pkce_challenge_method: 'S256'
        redirect_uris:
          - 'https://split.example.org/api/v1/auth/oidc/callback'
        scopes: ['openid', 'profile', 'email']
        response_types: ['code']
        grant_types: ['authorization_code']
        token_endpoint_auth_method: 'client_secret_basic'
```

```env
OIDC_ISSUER=https://auth.example.org
OIDC_CLIENT_ID=teilma
OIDC_CLIENT_SECRET=<the secret before hashing>
OIDC_LABEL=Authelia
```

Authelia sends the e-mail address and username only through the userinfo endpoint; teilma reads it there.

### Authentik

Applications → Create with provider → **OAuth2/OpenID Provider**:

- Client type: **Confidential**. Redirect URI: `https://split.example.org/api/v1/auth/oidc/callback` (strict).
- **Signing key: choose a certificate** (e.g. "authentik Self-signed Certificate"). Without one, Authentik signs ID tokens with HS256 and teilma refuses them.
- Scopes: `openid`, `email`, `profile` (the defaults). Grant type: authorization code.
- Restrict who may use teilma with a policy or group binding on the application if you use `OIDC_AUTO_CREATE=on`.

```env
OIDC_ISSUER=https://auth.example.org/application/o/<application slug>/
OIDC_CLIENT_ID=<client ID>
OIDC_CLIENT_SECRET=<client secret>
OIDC_LABEL=Authentik
```

### Pocket ID

Administration → OIDC Clients → Add OIDC Client: name `teilma`, **Confidential client**, callback URL `https://split.example.org/api/v1/auth/oidc/callback`. Then open the client:

- **Access → Allowed user groups:** new clients are restricted to groups. Choose **All Users** or add the groups that may use teilma.
- Enable **PKCE**.

```env
OIDC_ISSUER=https://id.example.org
OIDC_CLIENT_ID=<client ID>
OIDC_CLIENT_SECRET=<client secret>
OIDC_LABEL=Pocket ID
```

### Any other provider

Register a web application (confidential client) with the redirect URI above and the scopes `openid profile email`, and set `OIDC_ISSUER` to the URL in front of `/.well-known/openid-configuration`.

## iPhone home-screen app

The home-screen app has its own cookie storage. The login at the provider opens inside the app and returns to it. This depends on iOS and the provider and has not been verified on a real device for every provider. If the app ends up in Safari instead, or you stay on the login page, use a teilma password in the home-screen app (keep `PASSWORD_LOGIN=on` and set one on the profile page).

## Opened from another app (`?via=provider`)

An app that links to teilma, such as vorzimma, the overview of the home apps by the same author, can add `?via=provider` to the address: `https://split.example.org/?via=provider`, or a page, `…/g/1/balances?via=provider`. Without a session, teilma then skips its login page, starts the login at the provider right away and comes back to that page. Someone who is still logged in at the provider sees no login at all; someone logged in here already just sees the page.

- It needs `OIDC_ISSUER`; without it, the login page shows as usual.
- The parameter leaves the address before anything else happens. A login that fails comes back to the login page with its message (for example `oidc_no_account`) and does not start again: there is no loop.
- Only a path of teilma is taken as the page to come back to (letters, digits and `/ . _ ~ -`, at most 64 characters); anything else comes back to the start page.
- Links for people who log in with a password should not carry it: they would land at the provider.

How often people see the provider's login depends on how long it keeps them logged in (in Pocket ID: *Session duration*).

vorzimma also adds `from=home` when it opens teilma in a browser tab (not from its installed app, whose phone window has its own *Done*). With `VORZIMMA_URL` set, that tab then shows *vorzimma* with an arrow before the word mark: a plain link to that address, kept for the tab (also through the login at the provider) and gone in a tab opened otherwise. The address never comes from the link that opened teilma, so nobody can make it point elsewhere.

## Troubleshooting

The callback sends errors back into the app as a code in the address (`/login#error=…`, on the profile page for linking and confirming); the page shows them translated. The server log has the details (`OIDC login failed: …`).

| Code | Meaning |
|---|---|
| `oidc_provider_unavailable` | teilma cannot reach the provider (DNS, TLS, firewall, `SSL_CERT_FILE`). |
| `oidc_invalid_response` | The provider's answer failed a check: wrong issuer, audience, signature (HS256?), or a wrong client secret or redirect URI. |
| `oidc_state_invalid` | The login took longer than 10 minutes, was finished in another browser, or reloaded after it was done. |
| `oidc_denied` / `oidc_provider_error` | The provider refused or the person cancelled. |
| `oidc_no_account` | No account is linked to this provider account and `OIDC_AUTO_CREATE` is off: send an invitation, or let the person link it on the profile page. |
| `oidc_already_linked` | The provider account is linked to another teilma account. |
| `oidc_wrong_account` | A confirmation was done with a different provider account than the linked one. |
| `oidc_reauth_failed` | The provider did not ask for the login again although teilma asked it to (`auth_time` too old). |
| `oidc_not_for_link` | Links that confirm an e-mail address or finish a registration by mail cannot be used with the provider. |
