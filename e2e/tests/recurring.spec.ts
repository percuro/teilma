import { expect, test } from '@playwright/test';
import { addDays, addPerson, addRecurring, confirmDialog, createGroup, groupToday } from './helpers';

test('rent since last month: entered at once, and again every month', async ({ page, request }) => {
  const { group } = await createGroup(request);
  await addPerson(request, group.id, 'Jonas');
  const today = await groupToday(request, group.id);
  await page.goto(`/g/${group.id}/recurring`);
  await expect(page.getByText('Nichts wiederkehrend')).toBeVisible();
  await page.getByRole('link', { name: 'Neue wiederkehrende Ausgabe' }).click();
  await page.getByLabel('Betrag', { exact: true }).fill('900');
  await page.getByLabel('Wofür?').fill('Miete');
  await page.getByRole('combobox', { name: /^Alle/ }).selectOption('2');
  await page.getByLabel('Zeitraum').selectOption({ label: 'Wochen' });
  await page.getByLabel('Erstes Mal').fill(addDays(today, -20));
  await expect(page.getByText('Liegt der Tag zurück, wird Versäumtes gleich eingetragen.')).toBeVisible();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Gespeichert' })).toBeVisible();
  const row = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Miete' });
  await expect(row).toContainText('alle 2 Wochen · nächstes Mal');
  await expect(row).toContainText('€ 900,00');

  // Both days that have passed
  const { items } = (await (await request.get(`/api/v1/groups/${group.id}/entries`)).json()) as { items: { id: number; date: string; recurring_id: number }[] };
  expect(items.map((e) => e.date)).toEqual([addDays(today, -6), addDays(today, -20)]);
  await page.goto(`/g/${group.id}/entries/${items[0].id}`);
  await page.getByRole('link', { name: 'Automatisch eingetragen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Wiederkehrende Ausgabe' })).toBeVisible();
  await expect(page.getByLabel('Betrag', { exact: true })).toHaveValue('900');
  await page.goto(`/g/${group.id}/history`);
  await expect(page.getByRole('listitem').filter({ hasText: '„Miete“ eingetragen' }).first()).toContainText('automatisch');
});

test('stopped for a while, changed, and ended', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  const rent = await addRecurring(request, group.id, me, [me, jonas]);
  await page.goto(`/g/${group.id}/recurring/${rent.id}`);
  // Stopping it takes nothing away from what is being typed, and does not count as someone else's change
  await page.getByLabel('Betrag', { exact: true }).fill('950');
  await page.getByRole('button', { name: 'Anhalten' }).click();
  await expect(page.getByText('Angehalten. Es wird nichts eingetragen, bis jemand fortsetzt.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Wiederkehrend', exact: true })).toBeVisible();
  const row = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Miete' });
  await expect(row).toContainText('€ 950,00');
  await expect(row).toContainText('angehalten');
  await page.getByRole('link', { name: /Miete/ }).click();
  await page.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Läuft wieder' })).toBeVisible();
  await expect(page.getByText(/^Angehalten\. Es wird/)).toHaveCount(0);
  await page.goBack();
  await expect(row).not.toContainText('angehalten');
  await page.getByRole('link', { name: /Miete/ }).click();
  await page.getByRole('button', { name: 'Löschen', exact: true }).click();
  await confirmDialog(page, 'Löschen');
  await expect(page.getByText('Nichts wiederkehrend')).toBeVisible();
  await page.goto(`/g/${group.id}/history`);
  for (const what of ['angelegt', 'angehalten', 'fortgesetzt', 'geändert', 'gelöscht']) {
    await expect(page.getByText(`Wiederkehrend: „Miete“ ${what}`)).toBeVisible();
  }
});

test('when somebody who shares it leaves, it stops and asks', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  const lea = await addPerson(request, group.id, 'Lea');
  const rent = await addRecurring(request, group.id, me, [me, jonas, lea], { expense: { title: 'Streaming' } });
  expect((await request.patch(`/api/v1/groups/${group.id}/members/${lea}`, { data: { active: false } })).status()).toBe(200);
  // Brought forward, so that it is due now
  const { expense, unit, every, version } = (await (await request.get(`/api/v1/groups/${group.id}/recurring`)).json())[0];
  const due = await request.put(`/api/v1/groups/${group.id}/recurring/${rent.id}`, {
    data: { expense, unit, every, version, starts_on: await groupToday(request, group.id), ends_on: null },
  });
  expect(due.status(), await due.text()).toBe(200);

  await page.goto(`/g/${group.id}`);
  await page.getByRole('link', { name: 'Ansehen' }).click();
  await expect(page).toHaveURL(new RegExp(`/recurring/${rent.id}$`));
  const why = page.getByText(/^Angehalten, weil jemand aus der Teilung nicht mehr in der Gruppe ist/);
  await expect(why).toBeVisible();

  // Going on as it is does not work; without Lea it does
  await page.getByRole('button', { name: 'Fortsetzen und nachtragen' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Die Person gehört nicht zur Gruppe.' })).toBeVisible();
  await expect(why).toBeVisible();
  await page.getByRole('checkbox', { name: /^Lea/ }).uncheck();
  // Still there, should it have been a slip
  await expect(page.getByRole('checkbox', { name: /^Lea/ })).toBeVisible();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await page.getByRole('link', { name: /Streaming/ }).click();
  await expect(page.getByText('Seither ist ein Termin verstrichen.')).toBeVisible();
  await page.getByRole('button', { name: 'Fortsetzen und nachtragen' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Läuft wieder' })).toBeVisible();
  await page.goto(`/g/${group.id}`);
  await expect(page.getByRole('link', { name: /Streaming/ })).toContainText('bekommst € 450,00');
  await expect(page.getByRole('link', { name: 'Ansehen' })).toHaveCount(0);
});
