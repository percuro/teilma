# How amounts are split and settled

This document is the specification; the code follows it in two places: the server
(`backend/app/services/{money,settle,schedule}.py`) decides, the web app
(`frontend/src/lib/split.ts`) shows the same result before anything is sent. The worked examples in
`backend/tests/fixtures/` are checked against both.

All amounts are whole numbers in the smallest unit of their currency ("cents"). How many decimals a
currency has is in `currencies.json` (EUR 2, JPY 0, KWD 3). There is no floating-point arithmetic
anywhere.

## 1. Dividing an amount: `apportion`

`apportion(total, weights, offset)` divides `total` cents among people with the given whole, positive
weights. The people are always in ascending order of their id; `n` is their number.

1. The exact quota of person `i` is `total × weight[i] / sum(weights)`.
2. Everyone first gets the quota rounded down.
3. The cents still missing (fewer than `n`) go, one each, to the people with the largest part
   that was cut off in step 2.
4. If that part is equal for several people, the one that comes first counted from position
   `offset` wins: the order is `offset, offset+1, …, n−1, 0, 1, …, offset−1` (positions from 0).

The result always adds up to `total`.

`offset = (day + total) mod n`, where `day` is the number of the entry's date with 0001-01-01 as
day 1 (1970-01-01 is day 719163). It only moves the odd cent around, so that it is not always the
same person who pays it, and so that the web app and the server agree.

Example: 10.00 € among three people on 2026-11-24. `day` = 739944, `total` = 1000,
(739944 + 1000) mod 3 = 1. Each gets 333, one cent is left, all three cut-off parts are equal, so
the person at position 1 gets it: 333, 334, 333.

## 2. An expense

An expense has an amount in its own currency, one or more people who paid it, and one or more people
who share it.

**Total in the group's currency.** The same currency: the total is the amount. Another currency: the
rate says how many units of the group's currency one unit of the expense's currency is worth;
`total = amount × rate × 10^(decimals of the group's currency − decimals of the expense's currency)`,
rounded half up to a whole cent. Someone can also enter the total itself (what the bank charged);
then it counts as entered. A total that rounds to 0 is refused. The total is stored and never changes when rates change later.

**Payers.** Each payer has an amount in the expense's currency, above 0; together they are the
expense's amount. In the group's currency: `apportion(total, those amounts, offset)`.

**Shares.** `apportion(total, weights, offset)`, with weights depending on the method:

| Method | What is entered per person | Must add up to | Weight |
|---|---|---|---|
| `equal` | nothing | – | 1 |
| `amounts` | cents in the expense's currency, above 0 | the expense's amount | that amount |
| `percent` | hundredths of a percent, above 0 | 10000 | that value |
| `shares` | hundredths of a share, above 0 | – | that value |

`n` is the number of payers when dividing among payers and the number of sharing people when dividing
among them.

## 3. A payment

Someone gives money to someone else, always in the group's currency. It counts like an expense
that the giver paid and that is only for the receiver.

## 4. Balances

The balance of a person is everything they paid minus everything that is their share, over all entries
that are not deleted, in the group's currency. Above 0: they get money. Below 0: they owe money. The
balances of a group always add up to exactly 0.

Nothing is offset between groups. Over several groups, a person sees per currency the sum of the
groups where they get money and, separately, the sum of the groups where they owe some.

## 5. Who pays whom

**As few payments as possible** (the default). Only the balances count. The people whose balance is not
0 are divided into as many groups as possible that each add up to 0; a group of `k` people needs
`k − 1` payments. This gives the smallest possible number of payments. Within such a group, the person
who owes most pays the person who gets most, the smaller of the two amounts, until everything is
settled (equal amounts: lower id first). With more than 12 people whose balance is not 0, the search for
groups is skipped and everyone is one group; then it is at most `n − 1` payments. Several divisions can
be equally good; the server picks one, always the same for the same balances, and the web app shows
what the server says.

**Directly** (when the group switched that off). For each entry, every sharing person owes the
payers their share, divided among the payers in proportion to what they paid. What two people owe
each other over all entries is netted; what remains is one payment from one to the other. Nothing is netted around a circle of three.
Whoever has a share in what they paid themselves owes that part to nobody.

Dividing one entry among several payers, in whole cents: go through the sharing people in
ascending order of id; each one's share is divided by `apportion(share, what is still open per
payer, 0)` (payers with nothing open are left out), then that is taken off what is open. This way both
the shares and the paid amounts add up exactly.

## 6. Recurring expenses

A recurring expense has a first date and a rhythm: every 1 to 12 weeks, months or years. The dates
are always counted from the first date, never from the one before:

- weeks: first date + 7 × interval × k days
- months: the same day of the month, `interval × k` months later; if that month is shorter, its
  last day (first date 31 January: 28 February, 31 March, 30 April, …)
- years: like 12 × interval months (29 February: 28 February in other years)

Dates after the last date (if there is one) do not count.

## 7. Exchange rates

The European Central Bank publishes, on working days, how much of each currency one euro is worth. For
an entry of a given day the newest rate dated on that day or before counts, if it is at most 7 days
older; a rate published later is never used. Between two currencies: rate of the group's currency
divided by the rate of the expense's currency (the euro itself is 1), rounded half up to 10
significant digits. If neither of them is the euro, both rates must be from the same day: the newest
day that has both counts. Within one currency there is no rate.
