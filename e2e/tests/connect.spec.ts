import { createHash, randomBytes } from 'node:crypto';
import { expect, request as newRequest, test, type Page } from '@playwright/test';
import { addPerson, axeViolations, createGroup, openSetting } from './helpers';

// VORZIMMA_URL of the E2E instance (local.sh); nothing answers there, the browser only goes there
const HOME = 'https://home.example.org';

/** What the overview would open: its secret stays with it, only the hash travels. */
function ask(scopes: string) {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(24).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, state, address: `/connect?via=provider#state=${state}&code_challenge=${challenge}&scopes=${scopes}` };
}

/** Where the page sends the browser, without going there. */
async function wayBack(page: Page, press: () => Promise<void>) {
  await page.route(`${HOME}/**`, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>vorzimma</h1>' }));
  await press();
  await page.waitForURL(`${HOME}/connected**`);
  return new URLSearchParams(new URL(page.url()).hash.slice(1));
}

test('the overview is connected once, sees the groups and enters an expense', async ({ page, request, baseURL }) => {
  const { group } = await createGroup(request);
  await addPerson(request, group.id, 'Nora');
  const { verifier, state, address } = ask('balance,groups,unknown');

  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1, name: 'Mit vorzimma verbinden' })).toBeVisible();
  await expect(page.getByText('vorzimma (home.example.org) möchte')).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(2);
  // The request is off the address, and a reload keeps it
  expect(new URL(page.url()).hash).toBe('');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Verbinden' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Verbinden' })).toBeVisible();
  expect(await axeViolations(page, 'connect')).toEqual([]);
  const back = await wayBack(page, () => page.getByRole('button', { name: 'Verbinden' }).click());
  expect(back.get('state')).toBe(state);

  // The overview's server: no cookie, no CSRF header
  const server = await newRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: {} });
  const answer = await server.post('/api/v1/connect/token', { data: { code: back.get('code'), code_verifier: verifier } });
  expect(answer.status(), await answer.text()).toBe(201);
  const key = (await answer.json()) as { token: string; scopes: string[] };
  expect(key.scopes).toEqual(['balance', 'groups']);
  const headers = { Authorization: `Bearer ${key.token}` };
  const { groups } = (await (await server.get('/api/v1/key/groups', { headers })).json()) as { groups: { id: number; today: string; people: unknown[] }[] };
  const shown = groups.find((item) => item.id === group.id)!;
  expect(shown.people).toHaveLength(2);
  const entered = await server.post(`/api/v1/key/groups/${group.id}/expenses`, {
    headers,
    data: { title: 'Bäckerei', date: shown.today, amount_cents: 1850, currency: 'EUR' },
  });
  expect(entered.status(), await entered.text()).toBe(201);
  expect(await entered.json()).toMatchObject({ total_cents: 1850, my_share_cents: 925 });
  expect((await server.get('/api/v1/auth/me', { headers })).status()).toBe(403);

  // Answered: opening the page again has nothing to confirm
  await page.goto('/connect');
  await expect(page.getByText('Hier ist gerade nichts zu bestätigen')).toBeVisible();
  // Listed among the keys, and gone once the overview ends it
  await page.goto('/profile');
  const keys = await openSetting(page, 'Schlüssel für andere Apps');
  await expect(keys.getByText('home.example.org').first()).toBeVisible();
  expect((await server.delete('/api/v1/connect/token', { headers })).status()).toBe(204);
  expect((await server.get('/api/v1/key/balance', { headers })).status()).toBe(401);
  await server.dispose();
});

test('declining goes back without a code', async ({ page }) => {
  const { state, address } = ask('balance');
  await page.goto(address);
  const back = await wayBack(page, () => page.getByRole('button', { name: 'Abbrechen' }).click());
  expect(Object.fromEntries(back)).toEqual({ error: 'declined', state });
});

test('the request survives the login', async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: 'de-AT' });
  const page = await context.newPage();
  // Without via=provider: the login form of the app itself
  await page.goto(ask('balance').address.replace('?via=provider', ''));
  await expect(page.getByLabel('Passwort', { exact: true })).toBeVisible();
  const kept = await page.evaluate(() => window.sessionStorage.getItem('connect-request'));
  expect(JSON.parse(kept ?? '{}')).toMatchObject({ scopes: ['balance'] });
  await context.close();
});
