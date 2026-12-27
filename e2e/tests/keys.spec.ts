import { expect, request as newRequest, test, type Page } from '@playwright/test';
import {
  addExpense, addPerson, axeViolations, confirmDialog, createGroup, groupToday, joinByInvite, openSetting, uniqueName, uniqueUsername,
} from './helpers';

/** Opens the form for a new key in the profile and names it. */
async function newKey(page: Page, label: string) {
  await page.goto('/profile');
  const section = await openSetting(page, /^Schlüssel für andere Apps/);
  await section.getByRole('button', { name: 'Neuen Schlüssel erstellen' }).click();
  await section.getByLabel('Bezeichnung').fill(label);
  return section;
}

/** Another app: no cookie, no CSRF header. */
function otherAppWith(baseURL: string | undefined, key: string) {
  return newRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { Authorization: `Bearer ${key}` } });
}

test('a key for another app reads the own balance, nothing else, and nothing after it is revoked', async ({ request, browser, baseURL }) => {
  const { group, me } = await createGroup(request);
  // Someone new, so that the sums over all groups hold only what this test enters
  const bea = await joinByInvite(browser, request, group.id, 'Bea');
  const beaId = ((await (await bea.context.request.get('/api/v1/auth/me')).json()) as { id: number }).id;
  await addExpense(request, group.id, me, [me, beaId], { title: 'Einkauf', amount_cents: 2400 });
  const label = uniqueName('Startseite');

  const section = await newKey(bea.page, label);
  await expect(section.getByRole('radio', { name: /^Eigenen Stand lesen/ })).toBeChecked();
  await section.getByRole('button', { name: 'Schlüssel erstellen' }).click();
  const field = section.getByLabel('Der neue Schlüssel');
  await expect(field).toHaveValue(/^ak_/);
  expect(await axeViolations(bea.page, 'profile with a new key')).toEqual([]);
  const key = await field.inputValue();

  const otherApp = await otherAppWith(baseURL, key);
  const balance = await otherApp.get('/api/v1/key/balance');
  expect(balance.status()).toBe(200);
  expect(await balance.json()).toEqual({ totals: [{ currency: 'EUR', owed_to_me_cents: 0, i_owe_cents: 1200 }] });
  expect((await otherApp.get(`/api/v1/groups/${group.id}/balances`)).status()).toBe(403);

  await section.getByRole('button', { name: 'Fertig' }).click();
  await expect(field).toHaveCount(0);
  // The list learns of the use when it is loaded again
  await bea.page.reload();
  const row = section.getByRole('listitem').filter({ hasText: label });
  await expect(row).toContainText('zuletzt benutzt am');
  await row.getByRole('button', { name: 'Widerrufen' }).click();
  await confirmDialog(bea.page, 'Widerrufen');
  await expect(row).toHaveCount(0);
  expect((await otherApp.get('/api/v1/key/balance')).status()).toBe(401);
  await otherApp.dispose();
  await bea.context.close();
});

test('a key that may enter expenses adds one from outside, only once, and the app says where it came from', async ({ page, request, baseURL }) => {
  const { group } = await createGroup(request);
  await addPerson(request, group.id, 'Nora');
  // In two groups at least, the form asks for which one the key is
  await createGroup(request);
  const label = uniqueName('Einkaufszettel');

  const section = await newKey(page, label);
  await section.getByRole('radio', { name: /^Ausgaben anlegen/ }).check();
  await section.getByRole('combobox', { name: /^Gruppe/ }).selectOption({ label: group.name });
  await section.getByRole('button', { name: 'Schlüssel erstellen' }).click();
  const key = await section.getByLabel('Der neue Schlüssel').inputValue();
  await expect(section.getByRole('listitem').filter({ hasText: label })).toContainText('Ausgaben anlegen');

  const otherApp = await otherAppWith(baseURL, key);
  const expense = {
    headers: { 'Idempotency-Key': uniqueUsername() },
    data: { title: 'Bäckerei', date: await groupToday(request, group.id), amount_cents: 1850, currency: 'EUR' },
  };
  const first = await otherApp.post('/api/v1/key/expenses', expense);
  expect(first.status(), await first.text()).toBe(201);
  const entered = (await first.json()) as { id: number };
  expect(entered).toMatchObject({ path: `/g/${group.id}/entries/${entered.id}`, group_name: group.name, total_cents: 1850, my_share_cents: 925 });
  const second = await otherApp.post('/api/v1/key/expenses', expense);
  expect(second.status(), await second.text()).toBe(200);
  expect(second.headers()['idempotent-replayed']).toBe('true');
  expect(await second.json()).toMatchObject({ id: entered.id });
  // It may enter, not read
  expect((await otherApp.get('/api/v1/key/balance')).status()).toBe(403);
  await otherApp.dispose();

  await page.goto(`/g/${group.id}`);
  const row = page.getByRole('main').getByRole('link', { name: /Bäckerei/ });
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bäckerei' })).toBeVisible();
  await expect(page.getByRole('term').filter({ hasText: 'Kommt von' })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: label })).toBeVisible();
});
