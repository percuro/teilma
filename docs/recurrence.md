# Recurring tasks

How machma decides when a task is due. The rules live twice, in `backend/app/services/recurrence.py` and `frontend/src/lib/recurrence.ts`, and both are checked against the same cases in `backend/tests/fixtures/recurrence_cases.json`. The web app needs its copy to show the next date at once after a task was ticked off without a connection.

## The rule

| Field | Meaning |
|---|---|
| `freq` | `once`, `day`, `week`, `month` or `year` |
| `interval` | every N days, weeks, months or years (1–365); quarterly is `month` with 3 |
| `weekdays` | `week`: the days, bit 0 = Monday … bit 6 = Sunday; 0 = the weekday of the start |
| `month_day` | `month`, `year`: the day of the month (1–31), or −1 for the last day |
| `nth`, `nth_weekday` | `month`, `year`: the 1st–4th or last (−1) weekday (0 = Monday) of the month, e.g. "the second Tuesday" |
| `month` | `year`: the month (1–12); unset = the month of the start |
| `base` | `fixed` or `floating`, see below |

Without `month_day` and `nth`, a month or year rule keeps the day of its start. A day a month does not have becomes its last day: "monthly on the 31st" is the 28th (or 29th) in February and the 31st again in March, because every date is worked out from the rule, never from the date before.

Every rule counts from its start (`anchor_on`): "every two weeks" means the weeks 0, 2, 4 … after the week it started.

There is deliberately no RRULE (RFC 5545): it cannot express "counted from when it was done", and it leaves out months without a 31st instead of moving to their last day.

## Fixed or counted from when it was done

- **Fixed** ("fest"): the dates follow the calendar. Bins go out every Tuesday whether last week's were late or not.
- **Counted from when it was done** ("ab Erledigung"): the next date is the interval after the day it was done. The filter is changed three months after it was last changed. Such a rule has no calendar day to keep, so it takes no weekdays, day of the month or month. After a short month the day drifts: done on 31 January, due on 28 February, then on 28 March.

## What a task stores

Not a row per date, only where the series stands:

- `series_due`: the next regular date of the rule;
- `due_on`: the date shown, the same unless the task was postponed; empty means "some day" (one-off tasks only);
- `last_done_on`.

Changing a rule therefore never leaves a pile of old dates to clean up. Who did what is the separate log of completions.

## Ticking off

| Action | Fixed | Counted from when it was done |
|---|---|---|
| **Done** on day D | the first date after D and after the date that was due | D + interval |
| **Skipped** on day D | the same, but nothing counts as done | D + interval |
| **Postponed** to day P | only `due_on` becomes P; the series stays where it was | the same |

What follows from it:

- **Missed dates run together.** A weekly task not done for three weeks shows once, as overdue since the first of them, not three times. Done then, the next date is the next Tuesday after today. The app may say how many dates passed in between (`missed_count`), as a hint.
- **Early counts for the date that is due.** Done on Monday, Tuesday's bins are done, and the next date is the Tuesday after.
- **Postponed past the next date,** the two run together the same way: done on the postponed day, the next date is the first after it.
- A **one-off task** is closed when done; it cannot be skipped. It can be opened again.

## Taking turns

A task in turns keeps whose turn it is (`rotation_pos`, counted on in the order of the task). The turn only passes on when the person whose turn it was is the one who gets the credit, also when someone ticks it off for them (a parent for a child). Done by someone else for themselves, the same person stays on. Skipping never passes the turn on.

## Status and "today"

"Today" is the day in the household's time zone, with the hour its day ends (0–5, set on the household page): with 2, everything before 02:00 still belongs to the day before. Only the clock hour is compared, so the nights the clocks change are simply an hour shorter or longer, and dates never move.

| Status | `due_on` |
|---|---|
| overdue | before today (with the number of days) |
| today | today |
| soon | within the next six days |
| later | after that |
| some day | none |

## Pauses and absences

A task can rest: paused by itself until a day (`tasks.resume_on`, the first day it goes on), or because people are away (table `absences`: a person, or the household when `user_id` is empty, from a day to a day, both included).

A task rests on a day when

- the day is before its `resume_on`, or
- the household is away on it, or
- everyone it waits for is away on it: the person it belongs to; for a task in turns, every active person in the order. A task open to anyone waits for nobody and only rests with the household.

**Nothing of this is written into the task.** `series_due`, `due_on` and `rotation_pos` stay what they would be without the rest, so deleting an absence or ending a pause puts everything back. Only what is shown is worked out:

- A date on a day of rest moves to the first day after the rest. A task with a fixed rule takes its first regular date from that day on (bins stay on Tuesdays); every other task takes the day itself.
- While a task rests today and its date lies before the end of the rest, its status is `paused`: not overdue, no reminder, a part of its own in the app. A task that rests today but is due only after the rest keeps its ordinary status.
- In turns, whoever is away on the day the task is due (today, if it is overdue) is passed over; the next person who is there is named. The stored turn does not move, so someone who is back before the task is due is on again. If everyone is away, the task rests.
- Missed dates that fell into a rest are not counted.

**Ticking off** uses the rests that are over by the day of the tick. Done before or during a rest, a task counts for the date it was due, and the next date is worked out from there (and may then be moved by the rest when shown). Done after a rest, a little early, it counts for the moved date. Whoever is named as being on gets the credit, and the turn goes on from them; a person passed over lost that turn.

The board gives both: `series_due` and `due_on` as shown, `stored_series_due` and `stored_due_on` as kept, `resume_on`, and `rest` (`back_on`, and why: `task`, `household` or `away`) when the task rests today. With these and the list of absences the device works out the same, also without a connection (`frontend/src/lib/pauses.ts`, `backend/app/services/pauses.py`). The day read with a key (`/today`) uses the shown dates and leaves out what rests.

The reminder of a day is not sent to someone who is away on it, and never names a task that rests.

## The week ahead

The week in the app shows, for a task that repeats, also the dates after the one that is due. They are not stored anywhere: the app ticks its copy of the task off on each date in turn, on the device, with the same rules (`frontend/src/lib/week.ts`). An overdue task is taken as done today. A task counted from when it was done is taken as done on the day it is due. So the preview holds exactly as long as everything is done on its day by the person whose turn it is.

## Tests

- `backend/tests/test_recurrence_cases.py` and `frontend/src/lib/recurrence.test.ts` run every case of the fixture. Its expected dates are worked out from a calendar by hand.
- `backend/tests/test_pause_cases.py` and `frontend/src/lib/pauses.test.ts` do the same for pauses and absences, with `backend/tests/fixtures/pause_cases.json`.
- The same Python file compares the search, which jumps whole periods, with a walk day by day over four years for 2000 random rules, and checks that done on any day, no date of a fixed series is left out between that day and the next date.
