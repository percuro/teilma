# Design notes

Why teilma works the way it does. The parts every household app needs (accounts, groups, links, offline start) come from its siblings [fahrma](https://github.com/percuro/fahrma) and machma.

## What it is for

People who spend money for each other want to know two things: who owes whom, and how much. A flat share, a couple, a trip with friends. teilma keeps the expenses of such a group, works out the balances and suggests who pays whom. It is a notebook that can add up, not a bank: it moves no money, and nothing counts as paid until someone says so.

## Why a web app and no native apps

A web app runs on every phone and laptop, installs to the home screen, starts without a connection and needs no app store. Friends who are asked to join only open a link.

## One container, SQLite

A handful of groups writes a few rows a day. One process with one SQLite file is enough for that, is trivial to back up (one dump, one key, one folder of photos) and to move, and has nothing to operate besides itself.

## Whole cents, and balances that add up to nothing

Every amount is a whole number in the smallest unit of its currency; there is no floating-point arithmetic. What an expense means for each person is worked out once, when it is saved, and stored. The balances are the sum of those rows, so within a group they always add up to exactly 0. The odd cent of 10 € among three people goes to one of them, by a rule that does not always hit the same person. The rules, with examples, are in [calculation.md](calculation.md).

The server decides. The web app works out the same split to show it while someone is typing, also without a connection; both are checked against the same list of cases.

## The currency of a group

A group has one currency, and every expense ends up in it. For an expense in another currency the rate is looked up for its day, can be replaced by one's own or by the amount the bank charged, and is then stored with the expense: a rate that changes later changes no debt. The rates are the reference rates of the European Central Bank, because they are free, official and need no account; for currencies it does not publish, people enter the rate.

A group's currency is fixed with the first entry. Balances of groups in different currencies stand side by side and are never added up: that sum would depend on the day.

## One amount, one word, one sentence

Most expenses are paid by whoever enters them and divided among everybody in the same way as always. So the form asks for the amount and what it was for; who paid and how it is divided is one sentence below (*You paid, equally for everyone*) that opens, and day, category, note and photos are another. A line says what holds there, so nothing is hidden, only folded; what differs from the usual stands open. A group that usually divides differently, two thirds and one third for example, sets that once. It holds for exactly the people it was set for: when somebody comes or leaves, expenses start equally again until an admin has said what holds now, instead of guessing.

## Few payments, or the direct ones

By default the app suggests as few payments as possible. This can mean paying someone who never paid anything for you, which not everybody likes, so a group can switch it off; then everyone pays back those who paid for them. The balances are the same either way.

For whoever asks why they owe something, the balances page lists the entries since they were last even, each with what it changed for them.

## Everyone may change everything

In a group everyone may enter, change and delete, also what others entered. Anything else would mean asking someone to correct a typo. In return nothing happens unseen: the history says who changed which field from what to what, and a deleted entry can be brought back with one tap. If two people change the same entry at the same time, the second one is told and sees the current state first; nothing is silently overwritten.

Admins of a group only look after the group itself: its members, links and settings.

## Groups are separate

An entry belongs to a group, not to a person. People can be in as many groups as they like, and see over all of them what is open with whom. Other groups are invisible: a foreign ID answers 404, not 403.

Whoever still owes or is owed something cannot leave or be removed, because then nobody would be there to settle it with. Deleting one's own account is always possible.

## Members without an account

A child, or a friend who does not want a login, is a member with a name and nothing else. Expenses and payments can be theirs, entered by the others. A personal link later turns that member into an account: the entries stay with them, nothing is copied.

## One link for the group

A link per person is safe but tedious for a shared flat or a trip with eight people. So an admin can make one link for the group and put it where everybody reads it. It is worth more than a personal one, so it is limited: seven days, fifty people, one at a time, withdrawn with one tap, and by itself when somebody who has an account is removed from the group. Whoever opens it and is already in the group by name only, chooses that name and takes over what was entered for them; a place that has an account can never be taken. Everybody who comes in this way stands in the history.

## Coming from Splitwise

A group that exists elsewhere does not start again without its past. The CSV file of a group from Splitwise is read in the browser and shown before anything is saved: who is who, how the balances come out, which rows cannot be taken over and why. The file says for each expense only what it changed for each person, not who paid and who took part, so that is what is taken over: the balances come out exactly as they were, the details of a single expense may differ. It only goes into a group without entries, all at once or not at all. Tricount has no such file.

## Recurring expenses

A recurring expense is a template with the next date. On that day it becomes an ordinary expense that can be changed like any other. If that is not possible as agreed (someone who shares it has left, or there is no exchange rate), it is not entered in some other way: it stops, says why, and waits for a person to decide. What was missed in the meantime is only caught up on when asked to.

## Paying back

The app shows how to pay: IBAN and amount to copy, a GiroCode for euro, a PayPal.me link. A code cannot be scanned with the phone that shows it, which is why everything in it can be copied as well. The app cannot see whether a payment went through, so it does not pretend to: someone enters it.

Payment details are the most sensitive thing stored here:

- They are encrypted in the database with a key that is not in it (`SECRETS_KEY`), so a copy of the database alone does not give them away.
- Only those see them who, according to the suggested payments, are to pay that person right now. Being in the same group is not enough.
- They are never kept for offline use, are in no export of a group, and never appear in the history or a log.
- Changing them needs the password (or a fresh login at the provider), and the person paying sees when they were last changed: a swapped IBAN is the obvious fraud.

## Receipts

Photos are made smaller on the device and lose their metadata there, such as where they were taken. The server checks the format again and hands them out only to members of the group. They are files next to the database, not in it, so that the dump stays small. Nothing is read out of them.

## Without a connection

The app's files are kept by a service worker; the account, the groups and the latest entries by the app itself, so it opens in a mountain hut. New expenses, with their photos, wait on the device and are sent with an Idempotency-Key: a request whose answer got lost is not entered twice. Changing and deleting need a connection, because somebody else may have done the same in the meantime. Whoever logs out while something is still waiting is told so first.

## Keys for other apps do one thing

A key can either read one's own balance or enter an expense in one group. A budget app never needs to see the group, and a start page never needs the names behind a sum. Every route a key may reach is listed, a new route stays closed until it is added, and a test tries every route of the app with a key. The server keeps only its hash. See [api.md](api.md).

## Languages and errors with codes

The interface is German and English. The API never sends interface text: an error carries a stable code and its parameters, and the app turns them into a sentence in the person's language. The texts for every code are checked against the server by a test.

## Deleting an account

Deleting removes the login, the devices, the payment details and the name. What the account entered stays in groups where someone else has an account, under an anonymous name, because it is part of their balances too; every other group goes with it. Where the account was the last admin of a group, the longest-standing member takes over.

## E-mail is optional

Everything works with one-time links that people pass on themselves. With a mail server set up, the same links can be mailed, a forgotten password can be reset, and addresses are confirmed before they are used.

## Links that do not leak

The token of a one-time link sits in the URL fragment (`/invite#<token>`), which browsers never send to a server: it appears in no access log and no Referer header. The server stores only its hash, and the first use wins.

## What it does not do

No reading of receipts, no connection to a bank, no splitting of single items on a bill, no chat, no ranking of who paid most. Each of these is useful to someone, and each makes the simple case harder.

## Accessibility

See [accessibility.md](accessibility.md): keyboard, screen readers, contrast and text size are part of every view, and checked automatically. Debt is never shown by colour alone, and never in red: owing a friend 12 € is not an error.
