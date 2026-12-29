import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addExpense, addPerson, confirmDialog, createGroup, openMore, receiptPhoto } from './helpers';

// offline.spec.ts covers reading without a connection; this covers what is entered then.

const waiting = (page: Page) => page.getByRole('region', { name: 'Noch nicht gesendet' });
const sent = (page: Page) => page.getByRole('status').filter({ hasText: 'Eine wartende Ausgabe wurde gesendet' });
const entriesOf = async (request: APIRequestContext, groupId: number) =>
  ((await (await request.get(`/api/v1/groups/${groupId}/entries`)).json()) as { items: { title: string; total_cents: number; receipts: unknown[] }[] }).items;

async function enter(page: Page, title: string, amount: string) {
  await page.getByRole('navigation', { name: 'Seiten' }).getByRole('link', { name: 'Ausgabe eintragen' }).click();
  await page.getByLabel('Betrag', { exact: true }).fill(amount);
  await page.getByLabel('Wofür?').fill(title);
}

async function savedHere(page: Page) {
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Auf diesem Gerät gespeichert' })).toBeVisible();
}

test('an expense with a photo, entered without a connection, arrives once', async ({ page, request, context }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  await addExpense(request, group.id, me, [me, jonas], { title: 'Anreise', amount_cents: 1000 });
  await page.goto(`/g/${group.id}`);
  await expect(page.getByRole('link', { name: /Anreise/ })).toBeVisible();
  // The form is a file of its own: loaded once, it opens without a connection too
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await expect(page.getByRole('link', { name: /Anreise/ })).toBeVisible();
  const picture = { name: 'beleg.jpg', mimeType: 'image/jpeg', buffer: await receiptPhoto(page) };

  await context.setOffline(true);
  await enter(page, 'Almhütte', '34,80');
  await openMore(page);
  await page.getByTestId('receipt-library').setInputFiles(picture);
  await expect(page.getByRole('button', { name: 'Beleg 1 groß ansehen' })).toBeVisible();
  await savedHere(page);
  await expect(waiting(page)).toContainText('Almhütte');
  await expect(waiting(page)).toContainText('€ 34,80');
  await expect(waiting(page)).toContainText('wartet');

  // Still there after the app was closed and opened, and it can be changed before it is sent
  await page.reload();
  await waiting(page).getByRole('link', { name: /Almhütte/ }).click();
  await expect(page.getByText(/^Diese Ausgabe liegt nur auf diesem Gerät/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Beleg 1 groß ansehen' })).toBeVisible();
  await page.getByLabel('Betrag', { exact: true }).fill('36,80');
  await savedHere(page);
  await expect(waiting(page).getByRole('listitem')).toHaveCount(1);

  await context.setOffline(false);
  await expect(sent(page)).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Almhütte/ })).toContainText('€ 36,80 von dir');
  await expect.poll(async () => (await entriesOf(request, group.id)).map((e) => [e.title, e.total_cents, e.receipts.length]))
    .toEqual([['Almhütte', 3680, 1], ['Anreise', 1000, 0]]);
});

test('an answer lost on the way does not save the expense twice', async ({ page, request }) => {
  const { group } = await createGroup(request);
  await page.goto(`/g/${group.id}`);
  // The request reaches the server, the answer never arrives
  await page.route('**/api/v1/groups/*/expenses', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await enter(page, 'Seilbahn', '61,20');
  await savedHere(page);
  await expect(waiting(page)).toContainText('€ 61,20');
  await page.unroute('**/api/v1/groups/*/expenses');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(sent(page)).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  expect((await entriesOf(request, group.id)).map((e) => e.title)).toEqual(['Seilbahn']);
});

test('what the server refuses can be corrected or discarded', async ({ page, request, context }) => {
  const { group } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  await page.goto(`/g/${group.id}`);
  await expect(page.getByText('Noch keine Ausgaben')).toBeVisible();
  await enter(page, 'Vorbereitung', '1');
  await page.goBack();
  await context.setOffline(true);
  await enter(page, 'Museum', '18');
  await savedHere(page);
  await enter(page, 'Eis', '6');
  await savedHere(page);
  await expect(waiting(page).getByRole('listitem')).toHaveCount(2);

  // Meanwhile Jonas has left: a new expense cannot be split with them any more
  expect((await request.patch(`/api/v1/groups/${group.id}/members/${jonas}`, { data: { active: false } })).status()).toBe(200);
  await context.setOffline(false);
  await expect(page.getByRole('status').filter({ hasText: '2 wartende Ausgaben wurden abgelehnt' })).toBeVisible();
  await expect(waiting(page).getByText('abgelehnt')).toHaveCount(2);

  await waiting(page).getByRole('link', { name: /Museum/ }).click();
  await expect(page.getByRole('alert')).toContainText('Diese Ausgabe wurde nicht angenommen');
  await page.getByRole('checkbox', { name: /^Jonas/ }).uncheck();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Gespeichert$/ })).toBeVisible();
  await expect(waiting(page).getByRole('listitem')).toHaveCount(1);

  await waiting(page).getByRole('link', { name: /Eis/ }).click();
  await page.getByRole('button', { name: 'Verwerfen' }).click();
  await confirmDialog(page, 'Verwerfen');
  await expect(waiting(page)).toHaveCount(0);
  expect((await entriesOf(request, group.id)).map((e) => e.title)).toEqual(['Museum']);
});

test.describe('without the service worker', () => {
  // After a reload it fetches for the page, and WebKit does not let the test hold that back
  test.use({ serviceWorkers: 'block' });

  test('logging out asks before it throws away what waits', async ({ page, request, context }) => {
    const { group } = await createGroup(request);
    await page.goto(`/g/${group.id}`);
    await enter(page, 'Vorbereitung', '1');
    await page.route('**/api/v1/groups/*/expenses', (route) => route.abort('connectionreset'));
    await page.getByLabel('Wofür?').fill('Taxi');
    await savedHere(page);
    await page.goto('/profile');
    await page.getByRole('button', { name: 'Abmelden', exact: true }).click();
    await expect(page.locator('dialog.dialog:not(.receipt-viewer)')).toContainText('Eine Ausgabe wurde noch nicht gesendet');
    await confirmDialog(page, 'Abbrechen');
    await page.goto(`/g/${group.id}`);
    await expect(waiting(page)).toContainText('Taxi');
    await context.unrouteAll();
  });
});
