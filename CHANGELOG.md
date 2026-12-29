# Changelog

## 1.0.0-rc.1 (unreleased)

- **One invitation for all apps:** an admin who connects vorzimma can let it invite others here, into a group they choose while connecting, or only to an account. Whoever gets an invitation in vorzimma then comes to a single page here: it says which group it is and what vorzimma may do, makes the account and connects, in one go. Before, that was a link of its own, an account and connecting, one after the other. See [docs/api.md](docs/api.md#inviting-somebody-from-there).
- **An invitation with an account that is there:** opened with the login provider, a link into a group no longer says that this login already belongs to an account; it joins with that account.
- After logging in with the provider, the page that was asked for opens, not always the overview.
- One migration (`0002`): keys can carry the group they invite into. Going back to 0.1.0 needs the backup from before the update.

## 0.1.0-rc.2 (2026-12-28)

- **Connected with a tap:** with `VORZIMMA_URL` set, vorzimma, the household's overview, needs no key copied over. It opens teilma, teilma says in words what vorzimma may do, and after *Connect* it goes back. Connected like this, vorzimma shows the balance per person and enters expenses in the groups of the person; it cannot change or delete any. The connection is listed in the profile under the keys for other apps and can be ended there or in vorzimma; see [docs/api.md](docs/api.md#connecting-vorzimma).
- Fixed: in Safari, a tap on a link that leads out of the app could be undone by the app loading itself again.
- Fixed: a key that was withdrawn but is still in use elsewhere could lock out the valid keys that come from the same address, for a quarter of an hour at a time.
- Fixed: a new key for adding expenses could be refused when this device still remembered the account from before its first group was made.
- **The first version to install without building it:** the image is `ghcr.io/percuro/teilma`, for amd64 and arm64, signed; see [Installation](docs/self-hosting.md).
- Updated packages, among them FastAPI 0.168, SQLAlchemy 2.1.10, cryptography 51, Python 3.13.18 in the image, React Query and Vite 8.4. What every page needs is now a file of its own, so an update of the app loads less anew.
- No migration.

## 0.1.0-rc.1 (not released)

The first version: groups, expenses divided in four ways, balances and settling, other currencies, recurring expenses, receipts, payment details, history, keys for other apps, working without a connection.
