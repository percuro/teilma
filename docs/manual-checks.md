# Manual checks

The automated tests (see [Development](development.md)) run in Chromium and in WebKit on an iPhone screen. What they cannot do is done by hand on a real iPhone before every release that is not a release candidate: installing to the home screen, push notifications, a real loss of connection, and a screen reader. Note the date, the iOS version and what failed; a failure is fixed in another release candidate.

Two people are needed for some steps, or one person with a second device and a second account. The household has one member without an account ("Emma").

## Installed app

1. **Install:** open the address in Safari, Share → Add to Home Screen. The icon and the name are right; the app opens without Safari's bars and stays logged in after closing it.
2. **Light and dark:** switch the appearance of the phone. Both are readable; the top bar and the area around the notch follow. Then choose light and dark in the profile: the choice wins over the phone and is still there after a restart.
3. **Text size:** Settings → Display → Text Size to the largest step. Today, a list and the task sheet stay usable, nothing is cut off.

## Every day

1. **The line on Today:** type a task and press the Enter key of the phone's keyboard. It appears under Today as yours; the keyboard stays open for the next one. Type another, choose *Tomorrow* and *Anyone*: it appears under Soon.
2. **The sheet of a task:** tap a task (not its round button). The sheet comes from the bottom and can be reached with the thumb; a link in the note opens in Safari, and the app is still there afterwards. *Tomorrow* moves the task and closes the sheet.
3. **Done today:** tick two tasks. Both stand at the end of Today; the arrow takes one back, and it is due again where it was.
4. **The week:** on Today, choose *Week*. Seven days follow, each with its date; a task in turns names the right person on each of its days. Turn flight mode on and open the app again: the week is still there.
5. **Search:** on Lists, type a part of a title without its umlaut ("mull" for "Müll"). The task is found, with its list.

## Notifications

1. **Switch on:** Profile → Notifications → On this device, allow, then "Send test". The message arrives with the app closed.
2. **The daily reminder:** set the hour to the next full hour, have one task due today. The message arrives within a few minutes after the hour, names the task, and a tap opens Today. With nothing due, no message comes.
3. **A task given to you:** the second person gives you a task. The message arrives at once, and a tap opens that task.
4. **Taking turns:** the second person ticks off a task that then becomes your turn. No message comes.
5. **For a child:** switch on *Also what is due for Emma*, with one task of Emma's due today. The daily reminder names it as "Emma: …", also when nothing of your own is due.

## Without a connection

1. **Start:** flight mode on, open the app from the home screen. Today shows the state loaded last, and the banner says so.
2. **Tick off:** tick three tasks. Each shows its next date at once and is marked as waiting. Close the app and open it again: the ticks are still there.
3. **Catch up:** flight mode off. The waiting marks go away within a few seconds, and the second device shows the three tasks done once each.
4. **Two at once:** both devices in flight mode tick the same task, then both go online. It counts once, and the later device is told that someone was quicker.

## People and turns

1. **For a child:** tick off a task of Emma's. The message says "Done for Emma", and the overview counts it for Emma. "Change" gives the credit to yourself instead.
2. **Taking turns:** a task in turns between you, the second person and Emma. Done by the one whose turn it is, the next one is named. Done by someone else for themselves, the turn stays.
3. **Taking a place over:** create Emma's personal link and open it on a device that is not logged in. The page names Emma; after creating the account, her tasks and what was done for her are hers.

## Pauses and absences

1. **Pause:** open the sheet of a task due today and choose *1 week*. It leaves Today; *Show 1 paused task* brings it up, with the day it goes on. On its list it stands under *Paused*. *Go on now* in its sheet makes it due today again.
2. **Someone away:** Household → *Enter an absence*: the second person from today for three days. Their own tasks rest; a task in turns that would be theirs names the next person, also in the week. On their phone Today says they are entered as away, and no reminder comes at their hour.
3. **Everyone away:** enter everyone for two days. Today says when it goes on; nothing is overdue. Delete the entry: everything stands exactly as before, the overdue task with the same number of days.
4. **Without a connection:** with someone entered as away, flight mode on, tick a task in turns. The next date and the next person shown are the same as after catching up.

## Calendar

1. **Subscribe:** Profile → Calendar → *Create calendar address* → *Open in calendar*. The iPhone offers to subscribe; afterwards the calendar shows your tasks as all-day events, a weekly one on each of the next eight weeks, and none of anyone else's.
2. **A change arrives:** tick one of them off in the app, then refresh the calendars (pull down in the list of calendars). Its event of today is gone, the next one stays.
3. **Revoke:** Profile → Keys for other apps → revoke the key named *Calendar*. After the next refresh the calendar reports that it cannot load any more.

## VoiceOver

Settings → Accessibility → VoiceOver on. Swipe right and left to move, double-tap to act. A step passes when everything can be reached by swiping, every control says what it is and its state, and nothing is read twice or without meaning.

1. **Log in** and choose a household. The name of the page is read after every change of page.
2. **Today:** each task reads its title, when it is due ("overdue for 3 days", not only a colour) and whose it is. The round button says what it does ("… done").
3. **Tick off:** "Done" is read without moving there; Undo and Change can be reached before the message goes away.
4. **A new task:** every chip of how often, which day and who says whether it is chosen; the sentence with the rule and the next dates are read after a change.
5. **Taking turns:** move a person up and down in the order with the buttons; the new position is read.
6. **Who did what:** each person reads their name and number; choosing a person says that it is chosen.
7. **Household and profile:** swipe through every entry, and log out.
