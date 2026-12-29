import { expect, test } from '@playwright/test';
import { addExpense, addPayment, addPerson, confirmDialog, createGroup, joinByInvite, openDivision, openMore, type Group } from './helpers';

test('an expense is changed, and the history says what stood there before', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  const entry = await addExpense(request, group.id, me, [me, jonas], { title: 'Einkauf', amount_cents: 4000, note: 'Markt' });
  await page.goto(`/g/${group.id}/entries/${entry.id}`);
  await page.getByRole('link', { name: 'Ändern' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Ausgabe ändern' })).toBeVisible();
  await expect(page.getByLabel('Betrag', { exact: true })).toHaveValue('40');
  await page.getByLabel('Betrag', { exact: true }).fill('42,60');
  await openDivision(page);
  await page.getByRole('checkbox', { name: /^Jonas/ }).uncheck();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Gespeichert' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Einkauf' })).toBeVisible();

  const history = page.getByRole('region', { name: 'Was sich geändert hat' });
  const change = history.getByRole('listitem').filter({ hasText: '„Einkauf“ geändert' });
  await expect(change).toContainText('€ 40,00 → € 42,60');
  await expect(change).toContainText('Anteil Jonas');
  await expect(change).toContainText('€ 20,00 → nichts');
  await expect(history.getByRole('listitem')).toHaveCount(2);

  await page.getByRole('navigation', { name: 'Seiten' }).getByRole('link', { name: 'Verlauf' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: '„Einkauf“ eingetragen' })).toContainText('Du · ');
});

test('two people change the same expense: nothing is overwritten unseen', async ({ browser, page, request }) => {
  const { group, me } = await createGroup(request);
  const mika = await joinByInvite(browser, request, group.id, 'Mika');
  const { members } = (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as Group;
  const mikaId = members.find((m) => m.display_name === 'Mika')!.user_id;
  const entry = await addExpense(request, group.id, me, [me, mikaId], { title: 'Tanken', amount_cents: 5000 });
  const edit = `/g/${group.id}/entries/${entry.id}/edit`;
  await page.goto(edit);
  await openMore(page);
  await page.getByLabel('Notiz').fill('Volltanken in Linz');

  await mika.page.goto(edit);
  await mika.page.getByLabel('Betrag', { exact: true }).fill('55,00');
  await mika.page.getByRole('button', { name: 'Speichern' }).click();
  await expect(mika.page.getByRole('heading', { level: 1, name: 'Tanken' })).toBeVisible();

  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('alert')).toContainText('Das hat inzwischen jemand geändert');
  await expect(page.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  // What was typed is still there to copy, until the current state is asked for
  await expect(page.getByLabel('Notiz')).toHaveValue('Volltanken in Linz');
  await page.getByRole('button', { name: 'Aktuellen Stand laden' }).click();
  await expect(page.getByLabel('Betrag', { exact: true })).toHaveValue('55');
  await openMore(page);
  await page.getByLabel('Notiz').fill('Volltanken in Linz');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tanken' })).toBeVisible();
  const saved = (await (await request.get(`/api/v1/groups/${group.id}/entries/${entry.id}`)).json()) as { total_cents: number; note: string };
  expect(saved).toMatchObject({ total_cents: 5500, note: 'Volltanken in Linz' });
  await mika.context.close();
});

test('deleted by mistake: undone at once, or brought back from the history', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  const entry = await addExpense(request, group.id, me, [me, jonas], { title: 'Sofa', amount_cents: 90000 });
  const balance = async () =>
    ((await (await request.get(`/api/v1/groups/${group.id}/balances`)).json()) as { people: { user_id: number; balance_cents: number }[] }).people
      .find((p) => p.user_id === me)?.balance_cents;
  const remove = async () => {
    await page.goto(`/g/${group.id}/entries/${entry.id}`);
    await page.getByRole('button', { name: 'Löschen', exact: true }).click();
  };

  await remove();
  await confirmDialog(page, 'Abbrechen');
  expect(await balance()).toBe(45000);
  await remove();
  await confirmDialog(page, 'Löschen');
  await expect.poll(balance).toBe(0);
  await expect(page.getByRole('link', { name: /Sofa/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.getByRole('link', { name: /Sofa/ })).toBeVisible();
  expect(await balance()).toBe(45000);

  await remove();
  await confirmDialog(page, 'Löschen');
  await expect(page.getByRole('status').filter({ hasText: 'Gelöscht' })).toBeVisible();
  // Its page is still there, says who did it, and offers no change
  await page.goto(`/g/${group.id}/entries/${entry.id}`);
  await expect(page.getByText(/^Gelöscht von dir, /)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ändern' })).toHaveCount(0);
  await page.goto(`/g/${group.id}/history`);
  const deleted = page.getByRole('listitem').filter({ hasText: '„Sofa“ gelöscht' });
  await deleted.first().getByRole('button', { name: 'Zurückholen' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Wieder da' })).toBeVisible();
  await expect.poll(balance).toBe(45000);
  await expect(page.getByRole('button', { name: 'Zurückholen' })).toHaveCount(0);
});

test('a payment is entered, changed and deleted', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  await addExpense(request, group.id, me, [me, jonas], { title: 'Einkauf', amount_cents: 6000 });
  const payment = await addPayment(request, group.id, jonas, me, 2500);
  await page.goto(`/g/${group.id}`);
  const row = page.getByRole('link', { name: /Jonas an / });
  await expect(row).toContainText('erhalten € 25,00');
  await row.click();
  await page.getByRole('link', { name: 'Ändern' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Zahlung ändern' })).toBeVisible();
  await page.getByLabel('Betrag', { exact: true }).fill('30');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('region', { name: 'Was sich geändert hat' })).toContainText('€ 25,00 → € 30,00');
  await page.goto(`/g/${group.id}/balances`);
  await expect(page.getByText('Alles ausgeglichen')).toBeVisible();

  await page.goto(`/g/${group.id}/entries/${payment.id}`);
  await page.getByRole('button', { name: 'Löschen', exact: true }).click();
  await confirmDialog(page, 'Löschen');
  await expect(page.getByRole('status').filter({ hasText: 'Gelöscht' })).toBeVisible();
  await page.goto(`/g/${group.id}/balances`);
  await expect(page.getByRole('button', { name: /Jonas an dich/ })).toContainText('€ 30,00');
});
