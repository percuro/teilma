import { expect, test } from '@playwright/test';
import { addExpense, addPayment, addPerson, closeSheet, confirmDialog, createGroup, joinByInvite, openSetting, sheet } from './helpers';

test('switch the interface to English and back', async ({ page, request }) => {
  const { group } = await createGroup(request);
  const saved = async () => ((await (await request.get('/api/v1/auth/me')).json()) as { locale: string | null }).locale;
  await page.goto('/profile');
  const language = await openSetting(page, /^Sprache/);
  // Chosen is saved: no button to press
  await language.getByRole('radio', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect.poll(saved).toBe('en');
  await language.getByRole('button', { name: 'Close' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();

  await page.goto(`/g/${group.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Expenses' })).toBeVisible();
  // The third link is the plus button, named for screen readers only
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('link')).toHaveText(['Expenses', 'Balances', '', 'History', 'Group']);

  await page.goto('/profile');
  await (await openSetting(page, /^Language/)).getByRole('radio', { name: 'Same as the browser' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await closeSheet(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Profil' })).toBeVisible();
  // Saved on the server, not only shown: the tests after this one read German
  await expect.poll(saved).toBeNull();
});

test('group settings: name, time zone, currency and simplified payments', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const toast = page.getByRole('status').filter({ hasText: 'Gespeichert' });
  const stored = async () => (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as { timezone: string; currency: string; simplify: boolean };
  await page.goto(`/g/${group.id}/settings`);
  const name = await openSetting(page, /^Name der Gruppe/);
  await name.getByLabel('Name der Gruppe').fill(`${group.name} neu`);
  await name.getByRole('button', { name: 'Speichern' }).click();
  await expect(toast).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: `${group.name} neu` })).toBeVisible();

  const zone = await openSetting(page, /^Zeitzone/);
  await zone.getByRole('combobox', { name: /^Zeitzone/ }).selectOption('Europe/Vienna');
  await zone.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(toast.first()).toBeVisible();

  const currency = await openSetting(page, /^Währung/);
  await currency.getByRole('combobox', { name: /^Währung/ }).selectOption('CHF');
  await currency.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect.poll(async () => (await stored()).currency).toBe('CHF');

  // A tick is saved as it is tapped
  expect((await stored()).simplify).toBe(true);
  const simplify = await openSetting(page, /^Zahlungen zusammenfassen/);
  await simplify.getByRole('checkbox', { name: /^Zahlungen zusammenfassen/ }).click();
  await expect.poll(async () => (await stored()).simplify).toBe(false);
  await closeSheet(page);
  await expect(page.getByRole('button', { name: 'Zahlungen zusammenfassen Ausgeschaltet' })).toBeVisible();
  const saved = await stored();
  expect([saved.timezone, saved.currency, saved.simplify]).toEqual(['Europe/Vienna', 'CHF', false]);

  // With the first entry the currency is fixed
  await addExpense(request, group.id, me, [me], { title: 'Fondue', amount_cents: 4200, currency: 'CHF' });
  await page.reload();
  const locked = await openSetting(page, /^Währung/);
  await expect(locked.getByRole('combobox', { name: /^Währung/ })).toBeDisabled();
  await expect(locked.getByText('Die Währung steht fest, sobald etwas eingetragen ist.')).toBeVisible();
  await expect(locked.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  await closeSheet(page);
  const refused = await request.patch(`/api/v1/groups/${group.id}`, { data: { currency: 'EUR' } });
  expect(refused.status()).toBe(409);

  // The profile lists the group under its new name and leads back to its members
  await page.goto('/profile');
  await page.getByRole('link', { name: `${group.name} neu Du verwaltest sie` }).click();
  await expect(page.getByRole('heading', { name: 'Mitglieder' })).toBeVisible();
});

test('a setting opens and closes with the keyboard, and has an address', async ({ page }) => {
  await page.goto('/profile');
  const row = page.getByRole('button', { name: /^Geräte/ });
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(sheet(page).getByText('dieses Gerät')).toBeVisible();
  await expect(page).toHaveURL(/\?open=devices$/);
  await page.reload();
  await expect(sheet(page).getByText('dieses Gerät')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/profile$/);
  // An address that leads nowhere opens nothing
  await page.goto('/profile?open=nothing');
  await expect(row).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
});

test('the name is changed in its sheet', async ({ page, request }) => {
  const { display_name: before } = (await (await request.get('/api/v1/auth/me')).json()) as { display_name: string };
  await page.goto('/profile');
  const name = await openSetting(page, /^Name/);
  await name.getByLabel('Dein Anzeigename').fill('Anna Muster');
  await name.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Name Anna Muster' })).toBeVisible();
  expect((await request.patch('/api/v1/auth/me', { data: { display_name: before } })).status()).toBe(200);
});

test('removing a member asks for confirmation', async ({ page, request, browser }) => {
  const { group } = await createGroup(request);
  const sam = await joinByInvite(browser, request, group.id, 'Sam');
  await sam.context.close();
  await page.goto(`/g/${group.id}/settings`);
  // By username: "Sam" alone is also part of "zusammenfassen"
  const row = page.getByRole('main').locator('li', { hasText: `@${sam.username}` });
  const member = await openSetting(page, /^Sam/);
  await member.getByRole('button', { name: /^Austragen/ }).click();
  await confirmDialog(page, 'Abbrechen');
  await expect(row).not.toContainText('ausgetreten');
  await member.getByRole('button', { name: /^Austragen/ }).click();
  await confirmDialog(page, 'Austragen');
  await expect(row).toContainText('ausgetreten');
});

test('a member with an open balance cannot be removed, and the app says why', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const nora = await addPerson(request, group.id, 'Nora');
  await addExpense(request, group.id, me, [me, nora], { title: 'Einkauf', amount_cents: 3000 });
  await page.goto(`/g/${group.id}/settings`);
  const row = page.getByRole('main').locator('li', { hasText: 'Nora' });
  const member = await openSetting(page, /^Nora/);
  await member.getByRole('button', { name: /^Austragen/ }).click();
  await confirmDialog(page, 'Austragen');
  await expect(member.getByRole('alert')).toHaveText('Zuerst muss der Saldo ausgeglichen sein.');
  await closeSheet(page);
  await expect(row).not.toContainText('ausgetreten');
  const { members } = (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as { members: { user_id: number; active: boolean }[] };
  expect(members.find((m) => m.user_id === nora)!.active).toBe(true);
});

test('leave a group: not with an open balance, then with nothing open, and never as its last admin', async ({ page, request, browser }) => {
  const { group, me } = await createGroup(request);
  const ria = await joinByInvite(browser, request, group.id, 'Ria');
  const riaId = ((await (await ria.context.request.get('/api/v1/auth/me')).json()) as { id: number }).id;
  await addExpense(request, group.id, me, [me, riaId], { title: 'Einkauf', amount_cents: 3000 });
  await ria.page.goto(`/g/${group.id}/settings`);
  // Whoever does not run the group leaves it, but does not delete it
  await expect(ria.page.getByRole('button', { name: 'Gruppe löschen' })).toHaveCount(0);
  const goodbye = await openSetting(ria.page, 'Gruppe verlassen');
  await goodbye.getByRole('button', { name: 'Gruppe verlassen' }).click();
  await expect(goodbye.getByRole('alert')).toHaveText('Zuerst muss der Saldo ausgeglichen sein.');

  await addPayment(request, group.id, riaId, me, 1500);
  await goodbye.getByRole('button', { name: 'Gruppe verlassen' }).click();
  await expect(ria.page.getByText('Du hast die Gruppe verlassen')).toBeVisible();
  await expect(ria.page.getByText(/Du bist noch in keiner Gruppe/)).toBeVisible();
  expect((await ria.context.request.get(`/api/v1/groups/${group.id}`)).status()).toBe(404);
  await ria.context.close();

  await page.goto(`/g/${group.id}/settings`);
  await expect(page.getByRole('main').locator('li', { hasText: 'Ria' })).toContainText('ausgetreten');
  const last = await openSetting(page, 'Gruppe verlassen');
  await last.getByRole('button', { name: 'Gruppe verlassen' }).click();
  await expect(last.getByRole('alert')).toHaveText('Die Gruppe braucht mindestens eine verwaltende Person.');
});

test('a person without an account: add, rename and a personal link', async ({ page, request }) => {
  const { group } = await createGroup(request);
  await page.goto(`/g/${group.id}/settings`);
  const add = await openSetting(page, /^Person ohne Zugang/);
  await add.getByLabel('Name', { exact: true }).fill('Emma');
  await add.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(sheet(page)).toHaveCount(0);
  const row = page.getByRole('main').locator('li', { hasText: 'Emma' });
  await expect(row).toContainText('ohne Zugang');
  const member = await openSetting(page, /^Emma/);
  await member.getByRole('button', { name: 'Umbenennen' }).click();
  await member.getByLabel('Name', { exact: true }).fill('Emmi');
  await member.getByRole('button', { name: 'Speichern' }).click();
  // Back to the person, under the new name
  await expect(member.getByText('Emmi', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').locator('li', { hasText: 'Emmi' })).toBeVisible();
  await member.getByRole('button', { name: /^Link zum Übernehmen/ }).click();
  await member.getByRole('button', { name: 'Einladungslink erstellen' }).click();
  await expect(member.getByLabel('Link zum Übernehmen', { exact: true })).toHaveValue(/\/invite#/);
});
