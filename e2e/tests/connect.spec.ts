import { createHash, randomBytes } from 'node:crypto';
import { expect, request as newRequest, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import {
  addPerson, anonymousPage, axeViolations, createGroup, dexLogin, forgetProviderAccounts, OIDC, openSetting, OTHER_PASSWORD, uniqueUsername,
} from './helpers';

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

test.describe('somebody the overview invited', () => {
  // One set of accounts at the provider, for all of these
  test.describe.configure({ mode: 'serial' });

  /** What the overview's server does: a key that may invite, and with it a one-time link. */
  async function invited(page: Page, request: APIRequestContext, baseURL: string | undefined, into?: string) {
    const { group } = await createGroup(request);
    const { verifier, address } = ask('balance,groups,invite');
    await page.goto(address);
    await expect(page.getByText('den du in vorzimma einlädst')).toBeVisible();
    await page.getByLabel('Wer eingeladen wird, kommt in').selectOption({ label: into ?? group.name });
    const back = await wayBack(page, () => page.getByRole('button', { name: 'Verbinden' }).click());
    const server = await newRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: {} });
    const key = (await (await server.post('/api/v1/connect/token', { data: { code: back.get('code'), code_verifier: verifier } })).json()) as { token: string };
    const made = await server.post('/api/v1/connect/invitations', { headers: { Authorization: `Bearer ${key.token}` } });
    expect(made.status(), await made.text()).toBe(201);
    const { token } = (await made.json()) as { token: string };
    /** The overview's server again: the code becomes a key, and with it the groups it shows */
    const collect = async (code: string | null, secret: string) => {
      const answer = await server.post('/api/v1/connect/token', { data: { code, code_verifier: secret } });
      expect(answer.status(), await answer.text()).toBe(201);
      const got = (await answer.json()) as { token: string; account: string; scopes: string[] };
      const seen = await server.get('/api/v1/key/groups', { headers: { Authorization: `Bearer ${got.token}` } });
      const { groups } = (await seen.json()) as { groups: { name: string }[] };
      return { account: got.account, scopes: got.scopes, groups: groups.map((item) => item.name) };
    };
    return { group, invite: token, collect };
  }

  async function open(browser: Browser, invite: string, username: string) {
    const { context, page } = await anonymousPage(browser);
    const asked = ask('balance,groups,invite');
    await page.goto(`${asked.address}&invite=${invite}&name=Mia&username=${username}`);
    return { context, page, asked };
  }

  async function fillPassword(page: Page) {
    if (OIDC) await page.getByRole('button', { name: 'Lieber mit einem Passwort' }).click();
    await page.getByLabel('Passwort (mind. 12 Zeichen)').fill(OTHER_PASSWORD);
    await page.getByLabel('Passwort wiederholen').fill(OTHER_PASSWORD);
  }

  test('makes the account with a password, joins and connects on one page', async ({ page: mine, browser, request, baseURL }) => {
    const { group, invite, collect } = await invited(mine, request, baseURL);
    const username = uniqueUsername();
    const { context, page, asked } = await open(browser, invite, username);
    await expect(page.getByRole('heading', { level: 1, name: `Einladung zu „${group.name}“` })).toBeVisible();
    await expect(page.getByText(`Du heißt hier Mia (@${username}).`)).toBeVisible();
    // Inviting others is nothing for a new account
    await expect(page.getByRole('listitem')).toHaveCount(2);
    expect(new URL(page.url()).hash).toBe('');
    expect(await axeViolations(page, 'join and connect')).toEqual([]);
    await fillPassword(page);
    const back = await wayBack(page, () => page.getByRole('button', { name: 'Beitreten und verbinden' }).click());
    expect(back.get('state')).toBe(asked.state);
    expect(await collect(back.get('code'), asked.verifier)).toEqual({ account: 'Mia', scopes: ['balance', 'groups'], groups: [group.name] });

    // Used: the same link again leads nowhere, and says what to do
    const again = await open(browser, invite, uniqueUsername());
    await expect(again.page.getByRole('alert')).toContainText('abgelaufen oder schon benutzt');
    await expect(again.page.getByRole('link', { name: 'vorzimma öffnen' })).toHaveAttribute('href', HOME);
    await again.context.close();
    await context.close();
  });

  test('gets only an account when the admin chose no group', async ({ page: mine, browser, request, baseURL }) => {
    const { invite, collect } = await invited(mine, request, baseURL, 'keine Gruppe, nur ein Zugang');
    const { context, page, asked } = await open(browser, invite, uniqueUsername());
    await expect(page.getByRole('heading', { level: 1, name: 'Mit vorzimma verbinden' })).toBeVisible();
    await fillPassword(page);
    const back = await wayBack(page, () => page.getByRole('button', { name: 'Zugang anlegen und verbinden' }).click());
    expect(await collect(back.get('code'), asked.verifier)).toEqual({ account: 'Mia', scopes: ['balance', 'groups'], groups: [] });
    await context.close();
  });

  test('does it through the provider with one tap, also with an account that is there', async ({ page: mine, browser, request, baseURL }) => {
    test.skip(!OIDC, 'needs Dex: set E2E_OIDC=1');
    await forgetProviderAccounts(request);
    const username = uniqueUsername();
    const groups: string[] = [];
    // The first time it makes the account, the second time it finds it
    for (const taken of [false, true]) {
      const { group, invite, collect } = await invited(mine, request, baseURL);
      groups.push(group.name);
      const { context, page, asked } = await open(browser, invite, taken ? uniqueUsername() : username);
      const back = await wayBack(page, async () => {
        await page.getByRole('button', { name: 'Weiter mit Dex' }).click();
        await dexLogin(page, 'anna@example.org');
      });
      expect(back.get('state')).toBe(asked.state);
      const got = await collect(back.get('code'), asked.verifier);
      expect(got.account).toBe('Mia');
      expect(got.groups.toSorted()).toEqual(groups.toSorted());
      await page.goto('/profile');
      await expect(page.getByText(`@${username}`).first()).toBeVisible();
      await context.close();
    }
    await forgetProviderAccounts(request);
  });

  test('joins with the account that is signed in already', async ({ page, request, browser, baseURL }) => {
    const own = await invited(page, request, baseURL);
    const { group, invite, collect } = await invited(page, request, baseURL);
    const { context, page: other } = await anonymousPage(browser);
    const joined = await context.request.post('/api/v1/invites/accept', {
      data: { token: own.invite, username: uniqueUsername(), display_name: 'Ben', password: OTHER_PASSWORD },
    });
    expect(joined.status(), await joined.text()).toBe(200);
    const asked = ask('balance,groups,invite');
    await other.goto(`${asked.address}&invite=${invite}`);
    await expect(other.getByText(`Du trittst damit auch der Gruppe „${group.name}“ bei`)).toBeVisible();
    const back = await wayBack(other, () => other.getByRole('button', { name: 'Beitreten und verbinden' }).click());
    const got = await collect(back.get('code'), asked.verifier);
    expect(got).toMatchObject({ account: 'Ben', scopes: ['balance', 'groups'] });
    expect(got.groups.toSorted()).toEqual([own.group.name, group.name].toSorted());

    // The same link again: too late to join, but the groups they are in can be connected
    const late = ask('balance,groups');
    await other.goto(`${late.address}&invite=${invite}`);
    await expect(other.getByText('Die Einladung ist abgelaufen oder schon benutzt')).toBeVisible();
    const then = await wayBack(other, () => other.getByRole('button', { name: 'Verbinden', exact: true }).click());
    expect((await collect(then.get('code'), late.verifier)).account).toBe('Ben');
    await context.close();
  });

  test('gets no more than the page said, also with an account that may invite', async ({ page, request, baseURL }) => {
    const { invite, collect } = await invited(page, request, baseURL);
    const asked = ask('balance,groups,invite');
    await page.goto(`${asked.address}&invite=${invite}`);
    await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(2);
    const back = await wayBack(page, () => page.getByRole('button', { name: 'Beitreten und verbinden' }).click());
    expect((await collect(back.get('code'), asked.verifier)).scopes).toEqual(['balance', 'groups']);
  });
});
