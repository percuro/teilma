# Keys for other apps

Another app can work with a key instead of a login: a start page such as vorzimma shows what you owe and are owed, or a budget app enters an expense you share with others. A key does one of these two things and nothing else. It cannot log in, see entries, people or payment details, change a group or create other keys.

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

- The owner of the key paid, and the expense is divided equally among everyone who is in the group now. For anything else, open it in the app: `path` is its page below the app's address.
- `title` (up to 120 characters), `date` (tomorrow at the latest), `amount_cents` and `currency` are required; `category` and `note` are not. The categories are `groceries`, `eating_out`, `household`, `rent`, `utilities`, `transport`, `travel`, `leisure`, `children`, `health`, `gifts` and `other`.
- In another currency than the group's, it takes the reference rate of the day; `total_cents` and `my_share_cents` are in the group's currency.
- Send an `Idempotency-Key` (8 to 64 characters, new for each expense): if the answer gets lost and the same request is sent again, the expense is still there only once. The second answer has the status 200 instead of 201 and the header `Idempotent-Replayed: true`.
- The history of the group names the key's owner and the name of the key.

## Stability

`GET /health` and everything under `/api/v1/key` are stable: fields are only added, never removed or changed, and a test compares them with the first release on every change. Everything else under `/api/v1` serves the web app and may change in any release; a key cannot reach it anyway.

## Errors

Errors come as `{"detail": {"code": "…", "params": {…}, "message": "…"}}`.

| Status | Code | Meaning |
|---|---|---|
| 401 | `token_invalid` | Unknown, revoked or expired key, or the account is deactivated |
| 403 | `token_not_allowed` | A key cannot use this address |
| 403 | `token_missing_scope` | The key is for something else (`params.scope`) |
| 404 | `group_not_found` | The person is not (any more) in the group of the key |
| 422 | `idempotency_key_reused` | The Idempotency-Key was already used for something else |
| 422 | `date_out_of_range` | `date` is later than tomorrow or before 2000 |
| 422 | `rate_unknown` | There is no reference rate for this currency and day; enter the expense in the app |
| 422 | `amount_too_small` | The amount is less than a cent in the group's currency |
| 422 | `too_many_people` | More people in the group than an expense can be divided among |
| 429 | `too_many_attempts` | Too many wrong keys from this address; wait a quarter of an hour |

A field that is missing or not allowed gives the status 422 with a list of the fields in `detail`.
