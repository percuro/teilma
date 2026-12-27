# Manual checks

The automated tests (see [Development](development.md)) run in Chromium and in WebKit on an iPhone screen. What they cannot do is done by hand on a real iPhone before every release that is not a release candidate: installing to the home screen, the camera, a real loss of connection, paying with a banking app and PayPal, push notifications and a screen reader. Note the date, the iOS version and what failed; a failure is fixed in another release candidate.

Two people are needed for most steps, or one person with a second device and a second account. The group uses euro and has one member without an account ("Emma").

## Installed app

1. **Install:** open the address in Safari, Share → Add to Home Screen. The icon and the name are right; the app opens without Safari's bars and stays logged in after closing it.
2. **Light and dark:** switch the appearance of the phone. Both are readable; the top bar and the area around the notch follow. Then choose light and dark in the profile: the choice wins over the phone and is still there after a restart.
3. **Text size:** Settings → Display → Text Size to the largest step. The expenses, the balances and the sheet of a new expense stay usable, nothing is cut off.

## Camera

1. **A photo:** enter an expense and take a picture of a receipt. The camera opens, the photo is the right way up, readable when opened, and also shows on the second device.
2. **From the library:** attach an older photo (HEIC). It is accepted and readable.

## Without a connection

1. **Start:** flight mode on, open the app from the home screen. The groups show the state loaded last, and the banner says so.
2. **Enter:** enter two expenses, one with a photo from the camera. Both are marked as waiting. Close the app and open it again: they are still there.
3. **Catch up:** flight mode off. The waiting marks go away within a few seconds, and the second device shows each expense once, the photo with it.

## Paying

The second person has entered IBAN, account holder and PayPal.me name in the profile, and you owe them money.

1. **GiroCode:** show the code on one device and scan it with a banking app on another. Recipient, IBAN, amount and the group's name as reference are filled in. Do not send the transfer.
2. **IBAN and amount:** copy both and paste them into the banking app: nothing extra comes along.
3. **PayPal.me:** the link opens PayPal (app or page) with the right person, amount and currency. Do not send the payment.
4. **Entered:** record the payment in the app. The balances of both change. Once you owe nothing, the second person's payment details are no longer shown.

## Notifications

1. **Switch on:** Profile → Notifications → On this device, allow, then send the test message. It arrives with the app closed.
2. **A new expense:** the second person enters an expense with you in it. The message arrives at once, names your share, and a tap opens the group.
3. **Not for the one who did it:** enter an expense yourself. You get no message.
4. **Switched off:** switch off *payments*, then have the second person record a payment to you. No message comes.

## VoiceOver

Settings → Accessibility → VoiceOver on. Swipe right and left to move, double-tap to act. A step passes when everything can be reached by swiping, every control says what it is and its state, and nothing is read twice or without meaning.

1. **Log in** and choose a group. The name of the page is read after every change of page.
2. **Expenses:** each entry reads its title, amount, who paid and your share.
3. **A new expense:** every field has a name; how it is divided and who takes part say whether they are chosen; what is left to divide is read when it changes.
4. **Balances:** for each person the words say whether they get or owe money, not only a colour.
5. **Profile and group:** swipe through every entry, and log out.
