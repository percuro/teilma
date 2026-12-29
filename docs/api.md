# Keys for other apps

Another app can work with a key instead of a login: a start page such as vorzimma shows what you owe and are owed, or a budget app enters an expense you share with others. A key does one of these two things and nothing else. It cannot log in, see entries, people or payment details, change a group or create other keys. vorzimma does not need a key copied over: it can be [connected](#connecting-vorzimma), and then also sees the groups and, if an admin allowed that, [lets others in](#inviting-somebody-from-there).

## Creating a key

In the profile, under **Keys for other apps**: give it a name ("Start page"), choose what it is for and how long it is valid (30, 90 or 365 days, or until revoked). The key is shown once; copy it into the other app. The server keeps only a hash of it.

| For | Allows |
|---|---|
| `balance` | `GET /api/v1/key/balance`: what you get and owe over all your groups, as sums per currency |
| `expenses` | `POST /api/v1/key/expenses`: enter an expense you paid in one group, chosen when the key is created |

What a key is for is fixed when it is created: for something else, create a new one and revoke the old one.

A key belongs to its person. When the account is deactivated or deleted, the key stops working; a key for expenses also when the person leaves its group. Revoking it in the profile takes effect at once. The profile lists when each key was used last; creating and revoking appear in the person's security log, and a wrong key appears among the failed attempts of the instance.

Each person can have up to 20 keys.

## Using a key

Send it as a bearer token, without a cookie. `GET /api/v1/key` answers for every key and says what it is for:

```sh
curl -H "Authorization: Bearer ak_…" https://split.example.org/api/v1/key
```

```json
{
  "label": "Budget",
  "scope": "expenses",
  "display_name": "Anna",
  "group_id": 3,
  "group_name": "Flat",
  "currency": "EUR",
  "expires_at": null
}
```

`group_id`, `group_name` and `currency` are `null` for a key with `balance`.

## The balance

`GET /api/v1/key/balance` has one line for each currency your groups use, also when everything is settled; without any group, `totals` is empty. Both amounts are 0 or more and in the smallest unit of the currency (cents). They add up what is open in each group: with 10 euros to get in one group and 4 to pay in another, it says 1000 and 400, not 600.

```json
{ "totals": [{ "currency": "EUR", "owed_to_me_cents": 1000, "i_owe_cents": 400 }] }
```

## Entering an expense

```sh
curl -X POST -H "Authorization: Bearer ak_…" -H "Content-Type: application/json" \
  -H "Idempotency-Key: 5f0c0a52-8f7c-4a55-9d2f-0f6f2f1f7a10" \
  -d '{"title": "Groceries", "date": "2026-11-24", "amount_cents": 4210, "currency": "EUR"}' \
  https://split.example.org/api/v1/key/expenses
```

```json
{ "id": 58, "path": "/g/3/entries/58", "group_name": "Flat", "currency": "EUR", "total_cents": 4210, "my_share_cents": 2105 }
```

- The owner of the key paid, and the expense is divided among everyone who is in the group now: equally, or as the group usually does if an admin has set that (*Usual split*, for example 60 and 40 percent). For anything else, open it in the app: `path` is its page below the app's address.
- `title` (up to 120 characters), `date` (tomorrow at the latest), `amount_cents` and `currency` are required; `category` and `note` are not. The categories are `groceries`, `eating_out`, `household`, `rent`, `utilities`, `transport`, `travel`, `leisure`, `children`, `health`, `gifts` and `other`.
- In another currency than the group's, it takes the reference rate of the day; `total_cents` and `my_share_cents` are in the group's currency.
- Send an `Idempotency-Key` (8 to 64 characters, new for each expense): if the answer gets lost and the same request is sent again, the expense is still there only once. The second answer has the status 200 instead of 201 and the header `Idempotent-Replayed: true`.
- The history of the group names the key's owner and the name of the key.

## Connecting vorzimma

From 0.1.0-rc.2. With `VORZIMMA_URL` set, vorzimma can ask for its key itself. The person starts in vorzimma, teilma opens and says in words what vorzimma may do; one tap later both are connected. The key has `balance` and, only this way, `groups`: the person's groups with the names and balances of the people in them, and entering expenses there. It is listed in the profile under the host of `VORZIMMA_URL`, revoked there or in vorzimma, and still sees no entries and no payment details.

How it works, for the curious:

1. vorzimma opens `/connect#state=…&code_challenge=…&scopes=balance,groups` in the browser: `state` is random (16 to 128 characters of `A–Z a–z 0–9 _ -`), `code_challenge` the base64url SHA-256 of a secret it keeps (as in PKCE, `S256`). Both are in the fragment, so no server and no log sees them. With `?via=provider` before the `#`, someone logged out goes straight to the login provider.
2. The person agrees. The browser goes to `VORZIMMA_URL/connected#code=…&state=…`, or with `#error=declined&state=…`. The address is the configured one, never one from the request.
3. vorzimma's server collects the key, once and within two minutes:

```sh
curl -X POST https://split.example.org/api/v1/connect/token -H "Content-Type: application/json" \
  -d '{"code": "…", "code_verifier": "…"}'
# 201 {"token": "ak_…", "scopes": ["balance", "groups"], "account": "Anna"}
```

A wrong secret uses the code up. Scopes this version does not know are left out, so an older teilma can be connected with a newer vorzimma. `DELETE /api/v1/connect/token` with the key itself revokes it: that is how vorzimma ends the connection from its side.

With `groups`, vorzimma uses `GET /api/v1/key/groups` and `POST /api/v1/key/groups/{group_id}/expenses` (as above, and optionally `payer_id` and `people`: with `people` it is divided equally among them). `usual_split` says of a group that it usually does not divide equally. For a script, create a key by hand.

### Inviting somebody from there

From 1.0.0-rc.1. An admin can let vorzimma bring others here: then one invitation, made there, is enough for all the apps of the household.

1. vorzimma also asks for `invite`. teilma says so in words, and only to somebody who is admin of a group or of the instance; for everybody else the scope is left out of the answer. The admin chooses where the invited people get in: into one of the groups they manage or, as an admin of the instance, only to an account without a group. A key made by hand never has it.
2. When the invited person gets to teilma, vorzimma's server fetches a one-time link for them with the admin's key. It is valid for half an hour:

```sh
curl -X POST https://split.example.org/api/v1/connect/invitations -H "Authorization: Bearer ak_…"
# 201 {"token": "…", "expires_at": "2026-12-29T10:30:00"}
```

   If they need another one (the half hour is over, or they broke off), send the earlier link along: `{"instead_of": "<token>"}`. That one stops working, so nobody ever holds two. If somebody already came in with it, there is no other one: the answer is 409 `invite_used`, and they come to `/connect` without a link and log in.

3. It opens `/connect` for them as above, with `&invite=<token>` and, if it likes, `&name=…&username=…` as suggestions. teilma shows one page: which group, what vorzimma may do, and one button that makes the account (with the login provider or a password), joins and connects. Somebody with an account joins with that one.

The link does not take the place of a member without an account: for that, an admin of the group makes a personal link there. At most 20 links a day for each key. It stops working as soon as the owner of the key is no admin of the group (or, without a group, of the instance) any more, or the key is revoked. When the group is deleted, the key goes on for an account without a group, if its owner is an admin of the instance. What it made stands in the security log.

## Stability

From 1.0 on, teilma follows [Semantic Versioning](https://semver.org/) for everything you can build on. **Stable until 2.0** are:

- **The API you can reach with a key:** everything under `/api/v1/key`, how [vorzimma is connected](#connecting-vorzimma) and lets others in (`POST` and `DELETE /api/v1/connect/token`, `POST /api/v1/connect/invitations`), and `GET /api/health`. They are marked `x-stability: stable` in the API description.
- **The error format and the codes** [below](#errors).
- **The settings** in [configuration](configuration.md): names, meaning and defaults.
- **The export of a group:** the JSON document names its format, `group-export/1`, and only gets new fields; the CSV table keeps its columns in their order.
- **The data volume:** every 1.x starts on the data of an earlier one, also of a 0.1.0-rc, and migrates it.

Within 1.x nothing of this is removed or renamed, no request field becomes required, no limit becomes stricter and no field that always had a value becomes null. What may be added: operations, optional request fields, response fields, error codes and values of an enum (another category, for example). So **ignore fields and values you do not know** instead of failing on them. A test in every build compares the stable API with the one of 1.0.0.

**Internal** are all other operations under `/api/v1`. They serve the web app and may change in any release; a key cannot reach them.

**Not part of the promise** are the texts for people (`message`) and which payments are proposed to settle a group: they always settle it, but there can be more than one way.

## Errors

Errors come as `{"detail": {"code": "…", "params": {…}, "message": "…"}}`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `connect_code_invalid` | Wrong, used or expired code, or the wrong secret for it: start again |
| 401 | `token_invalid` | Unknown, revoked or expired key, or the account is deactivated |
| 403 | `token_not_allowed` | A key cannot use this address |
| 403 | `token_missing_scope` | The key is for something else (`params.scope`) |
| 403 | `admin_only` | Only an admin of the group can invite into it: the owner of the key is none (any more) |
| 403 | `instance_admin_only` | The key invites into no group, and its owner is no admin of the instance (any more) |
| 404 | `connect_off` | `VORZIMMA_URL` is not set |
| 422 | `connect_nothing_known` | None of the scopes asked for exists here |
| 404 | `group_not_found` | The person is not (any more) in the group of the key |
| 422 | `idempotency_key_reused` | The Idempotency-Key was already used for something else |
| 422 | `date_out_of_range` | `date` is later than tomorrow or before 2000 |
| 422 | `rate_unknown` | There is no reference rate for this currency and day; enter the expense in the app |
| 422 | `amount_too_small` | The amount is less than a cent in the group's currency |
| 422 | `too_many_people` | More people in the group than an expense can be divided among |
| 429 | `too_many_attempts` | Too many wrong keys from this address (valid ones go on): wait a quarter of an hour. With `POST /connect/invitations`: 20 links in a day |

A field that is missing or not allowed gives the status 422 with a list of the fields in `detail`.
