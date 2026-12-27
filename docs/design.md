# Design notes

Why machma works the way it does. The parts every household app needs (accounts, households, links, offline start) come from its sibling [fahrma](https://github.com/percuro/fahrma).

## What it is for

One household shares the chores that come back, and the ones that come up once: what is due today, whose turn it is, and who did what. It is a calm place to see that, not a game: no points, no streaks, no ranking.

## Why a web app and no native apps

A web app runs on every phone and laptop the household owns, installs to the home screen, starts without a connection and needs no app store. One code base keeps a small project maintainable.

## One container, SQLite

A household app has a handful of people writing a few rows a day. One process with one SQLite file is enough for that, is trivial to back up (one dump) and to move, and has nothing to operate besides itself.

## Households

Everything belongs to a household, not to a person: whoever leaves keeps nothing, whoever joins sees everything. Each person has their own login, so the audit log can say who changed what. A person can be in several households (their own and their parents', say) and switches on the profile page. Other households are invisible: a foreign ID answers 404, not 403.

## Only the next date is stored

A task that repeats has a rule and one date: when it is due next. There are no rows for future or missed dates. Changing the rule therefore changes nothing that already exists, and a task that was missed three times is one overdue task, not a pile of three. What was done is in the log, which keeps the title and the list of the task at that time, so the overview of who did what survives a task being deleted.

The rule is the app's own and not an iCalendar RRULE: a rule there cannot say "three months after it was last done", and it leaves the 31st out in February instead of taking the last day. The rules are written twice, on the server and in the app (for the preview in the sheet and for ticks made without a connection), and both are checked against the same list of cases; see [recurrence.md](recurrence.md).

## Whose turn it is, and who gets the credit

Two names are kept with every tick: who it counts for and who tapped. A parent ticking off a child's task gives the credit to the child. When people take turns, the turn passes on only when the person whose turn it was gets the credit: if someone else steps in for themselves, it stays that person's turn. Skipping moves the date and nothing else.

The overview of who did what is in the order of the household and never sorted by how much: it is there to see, not to compare.

## Members without an account

A child, or anyone who does not want a login, is a member with a name and nothing else. Tasks can be theirs, and others tick them off for them. A personal link later turns that member into an account: the tasks and the log stay with them, nothing is copied.

## Languages and errors with codes

The interface is German and English. The API never sends interface text: an error carries a stable code and its parameters, and the app turns them into a sentence in the person's language. The texts for every code are checked against the server by a test.

## Deleting an account

Deleting removes the login, the devices and the name. What the account entered stays in households that have other members, under an anonymous name; a household without anyone else goes with it. Where the account was the last admin of a household, the longest-standing member takes over.

## E-mail is optional

Everything works with one-time links that people pass on themselves. With a mail server set up, the same links can be mailed, a forgotten password can be reset, and addresses are confirmed before they are used.

## Keys for other apps read, nothing more

A household's start page or Home Assistant only needs to know what is due. A key opens exactly that one address and nothing else: every route a key may reach is listed, a new route stays closed until it is added, and a test tries every route of the app with a key. Ticking off stays in the app, where it is clear who did it. A key belongs to a person and one household and ends when the person leaves it; the server keeps only its hash.

## Links that do not leak

The token of a one-time link sits in the URL fragment (`/invite#<token>`), which browsers never send to a server: it appears in no access log and no Referer header. The server stores only its hash, and the first use wins.

## Starting without a connection

The app's files are kept by a service worker, the account and the household by the app itself, so it starts in a cellar without a signal. Changes made offline (ticking off) are queued with an Idempotency-Key, so a request whose answer got lost is never saved twice.

## Accessibility

See [accessibility.md](accessibility.md): keyboard, screen readers, contrast and text size are part of every view, and checked automatically.

