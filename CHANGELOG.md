# Changelog

## 1.0.0 (2026-12-29)

The first stable release. Tried as 1.0.0-rc.1 in the author's household; since then only the version and the docs have changed.

- **One invitation for all apps:** an admin who connects vorzimma can let it invite others here, into a group they choose while connecting, or only to an account. Whoever gets an invitation in vorzimma then comes to a single page here: it says which group it is and what vorzimma may do, makes the account and connects, in one go. Before, that was a link of its own, an account and connecting, one after the other. See [docs/api.md](docs/api.md#inviting-somebody-from-there).
- **An invitation with an account that is there:** opened with the login provider, a link into a group no longer says that this login already belongs to an account; it joins with that account.
- After logging in with the provider, the page that was asked for opens, not always the overview.
- **An expense in two steps:** the amount and what it was for. Who paid and how it is divided is one sentence with your own part in it, and opens when it is different this time; day, category, note and photos are behind *More*. The amount can be added up (*4.20 + 1.30*), and what you typed goes along when you change the group. The form starts in the group you entered something in last, at first in the one with the most people.
- **How a group usually divides:** set once, for example 60 and 40 percent, every new expense starts with it, also one entered in vorzimma or with a key. When somebody comes or leaves, it is equally again until an admin says what holds now.
- **One link for the whole group,** for seven days and fifty people, to be withdrawn at any time. Whoever is already in the group by name only chooses that name and takes over what was entered for them. The link for one person is still there.
- **From Splitwise:** an empty group can take over the CSV file of a group there. Before anything is saved you see who is who, the balances and what cannot be taken over.
- **Where does this come from?** The balances list the entries since you were last even, each with what it changed for you.
- **Reminding somebody:** a message with the amount to send yourself; teilma sends nothing on its own.
- **The same words in all apps of the household,** and one way to share a link, as a QR code too.
- A long press on the app's icon opens the form for a new expense (Android and desktop).
- **What stays until 2.0** is written down in [docs/api.md](docs/api.md#stability): what a key can do, how the household's overview connects, the settings, the export, the data.
- Two migrations (`0002`, `0003`) run at the start; they only add. An older version does not start on the new data: to go back, use the copy from before the update.
- Fixed: an admin who was removed from a group and came back with a link was an admin again. Now they are an ordinary member, and an admin decides about the rest.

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
