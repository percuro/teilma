import { expect, test } from '@playwright/test';
import {
  addExpense, addPerson, anonymousPage, axeViolations, closeSheet, confirmDialog, createGroup, fillAccount, joinByInvite, openDivision, openSetting,
  sheet, uniqueUsername, type Group,
} from './helpers';

test('one link for the whole group, and everyone finds their own name', async ({ browser, page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  await addPerson(request, group.id, 'Lea');
  await addExpense(request, group.id, me, [me, jonas], { title: 'Zeltplatz', amount_cents: 4000 });

  await page.goto(`/g/${group.id}/settings`);
  const invite = await openSetting(page, /^Jemanden einladen/);
  await expect(invite.getByText(/^Wer schon ohne Zugang eingetragen ist, wählt den eigenen Namen/)).toBeVisible();
  await invite.getByRole('button', { name: 'Link für die Gruppe erstellen' }).click();
  await expect(invite.getByText(/^Gilt bis .*, noch für 50 Personen\.$/)).toBeVisible();
  const url = await invite.getByLabel('Link für die Gruppe', { exact: true }).inputValue();
  // It is there again for whoever opens the sheet the next time, and on no other device but in the memory of this page
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(url.split('#')[1]);

  // Jonas takes over what was entered for them
  const first = await anonymousPage(browser);
  await first.page.goto(url);
  await expect(first.page.getByRole('heading', { level: 1, name: `Wer bist du in „${group.name}“?` })).toBeVisible();
  expect(await axeViolations(first.page, 'who are you')).toEqual([]);
  await first.page.getByRole('button', { name: 'Lea' }).click();
  await first.page.getByRole('button', { name: 'Ich bin jemand anderes' }).click();
  await first.page.getByRole('button', { name: 'Jonas' }).click();
  await expect(first.page.getByLabel('Dein Name')).toHaveValue('Jonas');
  await fillAccount(first.page, 'Jonas', uniqueUsername());
  await first.page.getByRole('button', { name: 'Zugang anlegen und Platz übernehmen' }).click();
  await expect(first.page.getByRole('main').getByRole('link', { name: /Zeltplatz/ })).toContainText('schuldest € 20,00');
  // The link opened once more leads straight into the group
  await first.page.goto('/');
  await first.page.goto(url);
  await expect(first.page).toHaveURL(new RegExp(`/g/${group.id}$`));
  await first.context.close();

  // Somebody new only sees who is still without an account
  const second = await anonymousPage(browser);
  await second.page.goto(url);
  await expect(second.page.getByRole('button', { name: 'Lea' })).toBeVisible();
  await expect(second.page.getByRole('button', { name: 'Jonas' })).toHaveCount(0);
  await second.page.getByRole('button', { name: 'Ich bin neu dabei' }).click();
  await fillAccount(second.page, 'Noa', uniqueUsername());
  await second.page.getByRole('button', { name: 'Zugang anlegen und beitreten' }).click();
  await expect(second.page.getByRole('navigation', { name: 'Seiten' })).toBeVisible();
  await second.context.close();
  const { members } = (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as Group & { members: { placeholder: boolean }[] };
  expect(members.map((m) => [m.display_name, m.placeholder]).slice(1).sort()).toEqual([['Jonas', false], ['Lea', true], ['Noa', false]]);

  // Withdrawn, it is worth nothing
  await page.reload();
  await expect(sheet(page).getByText(/noch für 48 Personen/)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Zurückziehen' }).click();
  await confirmDialog(page, 'Zurückziehen');
  await expect(sheet(page).getByRole('button', { name: 'Link für die Gruppe erstellen' })).toBeVisible();
  const late = await anonymousPage(browser);
  await late.page.goto(url);
  await expect(late.page.getByRole('alert')).toContainText(/ungültig|abgelaufen/);
  await late.context.close();
  await page.goto(`/g/${group.id}/history`);
  await expect(page.getByText('Link für die Gruppe erstellt')).toBeVisible();
});

test('a link for the group also works for whoever has an account', async ({ browser, request }) => {
  const { group: elsewhere } = await createGroup(request);
  const mika = await joinByInvite(browser, request, elsewhere.id, 'Mika');
  const { group } = await createGroup(request);
  await addPerson(request, group.id, 'Mika');
  const link = await request.post(`/api/v1/groups/${group.id}/link`);
  expect(link.status(), await link.text()).toBe(201);
  await mika.page.goto(((await link.json()) as { url: string }).url);
  await mika.page.getByRole('button', { name: 'Mika' }).click();
  await mika.page.getByRole('button', { name: 'Platz übernehmen' }).click();
  await expect(mika.page).toHaveURL(new RegExp(`/g/${group.id}$`));
  const { members } = (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as Group;
  expect(members).toHaveLength(2);
  await mika.context.close();
});

test('two thirds and one third: every new expense starts with the usual split', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  const myName = group.members[0].display_name;
  await page.goto(`/g/${group.id}/settings`);
  await expect(page.getByRole('button', { name: /^Übliche Teilung/ })).toContainText('Für alle gleich');
  const usual = await openSetting(page, /^Übliche Teilung/);
  await usual.getByRole('button', { name: 'Prozent' }).click();
  await usual.getByLabel(`Prozent für ${myName}`).fill('70');
  await expect(usual.getByText('Noch 30 % offen')).toBeVisible();
  await expect(usual.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  await usual.getByLabel('Prozent für Jonas').fill('30');
  await usual.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Übliche Teilung/ })).toContainText('70');

  const sharesOf = async (title: string) => {
    const { items } = (await (await request.get(`/api/v1/groups/${group.id}/entries`)).json()) as {
      items: { title: string; shares: { user_id: number; total_cents: number }[] }[];
    };
    const entry = items.find((item) => item.title === title)!;
    return [me, jonas].map((id) => entry.shares.find((share) => share.user_id === id)?.total_cents);
  };
  const enter = async (title: string) => {
    await page.goto(`/g/${group.id}/new`);
    await page.getByLabel('Betrag', { exact: true }).fill('50');
    await page.getByLabel('Wofür?').fill(title);
  };
  const save = async () => {
    await page.getByRole('button', { name: 'Speichern' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Gespeichert' })).toBeVisible();
  };
  await enter('Wocheneinkauf');
  await expect(page.locator('summary').filter({ hasText: 'Du hast bezahlt, geteilt wie üblich' })).toContainText(/Dein Anteil: €\s35,00/);
  await save();
  expect(await sharesOf('Wocheneinkauf')).toEqual([3500, 1500]);
  // A single one can still be divided in another way
  await enter('Kino');
  await openDivision(page);
  await page.getByRole('group', { name: 'Wie wird geteilt?' }).getByRole('button', { name: 'Gleich', exact: true }).click();
  await save();
  expect(await sharesOf('Kino')).toEqual([2500, 2500]);

  // With somebody new it does not hold any more, and says so
  await addPerson(request, group.id, 'Lea');
  await page.goto(`/g/${group.id}/settings`);
  await expect(page.getByRole('button', { name: /^Übliche Teilung/ })).toContainText('Gilt gerade nicht');
  await enter('Pizza');
  await expect(page.locator('summary').filter({ hasText: 'Du hast bezahlt, für alle gleich' })).toBeVisible();
  await page.goto(`/g/${group.id}/history`);
  await expect(page.getByText('Übliche Teilung geändert')).toBeVisible();
});

const SPLITWISE = `Date,Description,Category,Cost,Currency,Robin Beispiel,Jonas
2026-05-01,Einkauf,Groceries,30.00,EUR,20.00,-20.00
2026-05-02,"Pizza, groß",Dining out,18.00,EUR,-9.00,9.00
2026-05-03,Jonas paid Robin B.,Payment,5.00,EUR,-5.00,5.00
2026-05-04,Taxi in Zürich,Taxi,12.00,CHF,6.00,-6.00

2026-05-31,Total balance, , ,EUR,6.00,-6.00
`;

test('a group moves over from Splitwise', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  const myName = group.members[0].display_name;
  await page.goto(`/g/${group.id}/settings`);
  await page.getByRole('main').getByRole('link', { name: /^Aus Splitwise übernehmen/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Aus Splitwise übernehmen' })).toBeVisible();
  const file = page.getByLabel('Datei von Splitwise (CSV)');
  await file.setInputFiles({ name: 'fotos.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') });
  await expect(page.getByRole('alert')).toContainText('Das ist keine Tabelle einer Gruppe aus Splitwise');
  await file.setInputFiles({ name: 'export.csv', mimeType: 'text/csv', buffer: Buffer.from(SPLITWISE) });
  await expect(page.getByText(/^3 Einträge, .* in Euro$/)).toBeVisible();
  // Jonas is found by the name; the own one has to be chosen
  await expect(page.getByLabel(/^Jonas/)).toHaveValue(String(jonas));
  await expect(page.getByText('Bei keinem Namen bist du ausgewählt.')).toBeVisible();
  await page.getByLabel(/^Robin Beispiel/).selectOption({ label: `${myName} (du)` });
  await expect(page.getByText('Bei keinem Namen bist du ausgewählt.')).toHaveCount(0);
  await page.getByLabel(/^Jonas/).selectOption({ label: `${myName} (du)` });
  await expect(page.getByRole('alert')).toContainText('Zwei Namen stehen für dieselbe Person.');
  await page.getByLabel(/^Jonas/).selectOption({ label: 'Jonas' });
  await page.locator('summary').filter({ hasText: 'Eine Zeile wird nicht übernommen' }).click();
  await expect(page.getByText('Ein Eintrag in CHF')).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    expect(await axeViolations(page, `the import, ${scheme}`)).toEqual([]);
  }
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.getByRole('button', { name: '3 Einträge übernehmen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Salden' })).toBeVisible();
  const { people } = (await (await request.get(`/api/v1/groups/${group.id}/balances`)).json()) as { people: { user_id: number; balance_cents: number }[] };
  expect(Object.fromEntries(people.map((p) => [p.user_id, p.balance_cents]))).toEqual({ [me]: 600, [jonas]: -600 });

  // Only once: with entries in the group it is not offered any more
  await page.goto(`/g/${group.id}/settings`);
  await expect(page.getByRole('button', { name: /^Daten herunterladen/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Aus Splitwise/ })).toHaveCount(0);
  await page.goto(`/g/${group.id}/import`);
  await expect(page.getByText(/^Das geht nur in einer Gruppe, die du verwaltest/)).toBeVisible();
  await page.goto(`/g/${group.id}/history`);
  await expect(page.getByText('3 Einträge aus Splitwise übernommen')).toBeVisible();
});

test('where a balance comes from, and a friendly reminder', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  await page.addInitScript(() => {
    // Neither engine lets a test read the clipboard in the same way
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => void sessionStorage.setItem('copied', text) } });
  });
  await addExpense(request, group.id, me, [me, jonas], { title: 'Brunch', amount_cents: 3000, date: '2026-01-10' });
  const back = await request.post(`/api/v1/groups/${group.id}/payments`, { data: { date: '2026-01-12', from_user_id: jonas, to_user_id: me, amount_cents: 1500 } });
  expect(back.status(), await back.text()).toBe(201);
  await addExpense(request, group.id, me, [me, jonas], { title: 'Kinokarten', amount_cents: 2400 });
  await page.goto(`/g/${group.id}/balances`);
  await page.getByRole('button', { name: 'Wie kommt das zustande?' }).click();
  await expect(sheet(page)).toContainText('Zuletzt ausgeglichen warst du am');
  await expect(sheet(page).getByRole('listitem')).toHaveCount(1);
  await expect(sheet(page).getByRole('link', { name: /Kinokarten/ })).toContainText('bekommst € 12,00');
  await closeSheet(page);

  await page.getByRole('button', { name: /^Jonas an dich/ }).click();
  await sheet(page).getByRole('button', { name: 'Jonas erinnern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Nachricht kopiert, jetzt noch verschicken' })).toBeVisible();
  // Without an account there is nothing to open: only the sum
  expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toMatch(new RegExp(`^Hallo Jonas, in „${group.name}“ sind noch €\\s12,00 an mich offen\\.$`));
});
