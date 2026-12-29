import { readdirSync, readFileSync } from 'node:fs';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test';

/** The product name, from the same file the app is built with. */
export const APP_NAME = (JSON.parse(readFileSync(join(import.meta.dirname, '../../brand.json'), 'utf8')) as { name: string }).name;

export interface Group {
  id: number;
  name: string;
  members: { user_id: number; display_name: string }[];
}

let counter = 0;

/** Unique name per test run, so tests never see each other's data. */
export function uniqueName(prefix: string): string {
  counter += 1;
  return `${prefix} ${Date.now().toString(36)}${counter}`;
}

async function created<T>(response: Awaited<ReturnType<APIRequestContext['post']>>): Promise<T> {
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as T;
}

/** A new group; the e2e account is its admin. */
export async function createGroup(request: APIRequestContext) {
  const group = await created<Group>(await request.post('/api/v1/groups', { data: { name: uniqueName('Gruppe') } }));
  return { group, me: group.members[0].user_id };
}

export const OTHER_PASSWORD = 'e2e-password-456';

/** A one-time link of the group (PUBLIC_URL/invite#<token>). */
export async function groupInvite(request: APIRequestContext, groupId: number) {
  return created<{ url: string; expires_at: string }>(await request.post(`/api/v1/groups/${groupId}/invites`));
}

/** A fresh browser without the e2e account's session. */
export async function anonymousPage(browser: Browser) {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale: 'de-AT' });
  return { context, page: await context.newPage() };
}

/** Fills the account form of the invitation and registration pages. */
export async function fillAccount(page: Page, name: string, username: string) {
  await page.getByLabel('Dein Name').fill(name);
  await page.getByLabel('Benutzername').fill(username);
  await page.getByLabel('Passwort (mind. 12 Zeichen)').fill(OTHER_PASSWORD);
  await page.getByLabel('Passwort wiederholen').fill(OTHER_PASSWORD);
}

export function uniqueUsername(): string {
  return uniqueName('user').replace(' ', '-').toLowerCase();
}

/** Registers a second person through the invitation page in a separate browser context. */
export async function joinByInvite(browser: Browser, request: APIRequestContext, groupId: number, name: string) {
  const invite = await groupInvite(request, groupId);
  const { context, page } = await anonymousPage(browser);
  const username = uniqueUsername();
  await page.goto(invite.url);
  await fillAccount(page, name, username);
  await page.getByRole('button', { name: 'Zugang anlegen und beitreten' }).click();
  await expect(page.getByRole('navigation', { name: 'Seiten' })).toBeVisible();
  return { context, page, username };
}

/** Confirms the app's own confirmation dialog (it replaces window.confirm). */
export async function confirmDialog(page: Page, button: string | RegExp) {
  // A sheet below it is a dialog too, and so is the closed viewer of the receipts
  const dialog = page.locator('dialog.dialog:not(.receipt-viewer)');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: button }).click();
  await expect(dialog).toBeHidden();
}

/** Opens the second stage of a form, found by the words on it. */
export async function unfold(scope: Page | Locator, words: string | RegExp) {
  const summary = scope.locator('details.more-fields > summary').filter({ hasText: words });
  await expect(summary).toBeVisible();
  if (!(await summary.evaluate((element) => (element.parentElement as HTMLDetailsElement).open))) await summary.click();
}

/** Who paid an expense and how it is divided: one sentence as long as it is the usual. */
export const openDivision = (page: Page) => unfold(page, /ha(t|st|ben) bezahlt/);
/** Day, category, note and photos of an expense. */
export const openMore = (page: Page) => unfold(page, /^Mehr(?!ere)/);

/** The sheet that is open over the page: a setting, a person of the group. */
export const sheet = (page: Page) => page.locator('dialog.sheet');

/** Taps a row of the profile, the group or the administration, found by its name; the sheet it opens. */
export async function openSetting(page: Page, name: string | RegExp) {
  await page.getByRole('main').getByRole('listitem').getByRole('button', { name }).first().click();
  await expect(sheet(page)).toBeVisible();
  return sheet(page);
}

export async function closeSheet(page: Page) {
  await sheet(page).getByRole('button', { name: 'Schließen' }).click();
  await expect(sheet(page)).toHaveCount(0);
}

/**
 * Mails of the instance, written as files when it runs with MAIL_DIR (see docs/development.md).
 * E2E_MAIL_DIR is that directory as seen from the tests; without it, mail tests are skipped.
 */
export const MAIL_DIR = process.env.E2E_MAIL_DIR;

export interface Mail {
  to: string;
  subject: string;
  body: string;
  link: string | null;
}

function decodeQuotedPrintable(text: string): string {
  const bytes = text.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

/** Header values like "=?utf-8?q?f=C3=BCr?=" (RFC 2047). */
function decodeHeader(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?utf-8\?([qb])\?(.*?)\?=/gi, (_, kind: string, text: string) =>
      kind.toLowerCase() === 'b'
        ? Buffer.from(text, 'base64').toString('utf8')
        : decodeQuotedPrintable(text.replace(/_/g, ' ')),
    );
}

export function mailsTo(address: string): Mail[] {
  if (!MAIL_DIR) return [];
  return readdirSync(MAIL_DIR)
    .filter((name) => name.endsWith('.eml'))
    .sort()
    .map((name) => {
      const raw = readFileSync(join(MAIL_DIR, name), 'utf8');
      const [folded, ...rest] = raw.split(/\r?\n\r?\n/);
      const head = folded.replace(/\r?\n[ \t]+/g, ' ');
      const header = (key: string) => decodeHeader(head.match(new RegExp(`^${key}: (.*)$`, 'mi'))?.[1].trim() ?? '');
      const body = decodeQuotedPrintable(rest.join('\n\n'));
      return { to: header('To'), subject: header('Subject'), body, link: body.match(/https?:\/\/\S+\/invite#[A-Za-z0-9_-]+/)?.[0] ?? null };
    })
    .filter((mail) => mail.to === address);
}

/** Waits for the next mail to an address (after `seen` earlier ones). */
export async function nextMail(address: string, seen = 0): Promise<Mail> {
  await expect.poll(() => mailsTo(address).length, { timeout: 10_000 }).toBeGreaterThan(seen);
  return mailsTo(address)[seen];
}

export function uniqueEmail(): string {
  return `${uniqueUsername()}@example.org`;
}

/**
 * Push notifications of the instance, written as JSON files when it runs with PUSH_DIR.
 * E2E_PUSH_DIR is that directory as seen from the tests; without it, those tests are skipped.
 */
export const PUSH_DIR = process.env.E2E_PUSH_DIR;

export interface PushMessage {
  endpoint: string;
  title: string;
  body: string;
  url: string;
  tag: string;
}

export function pushesTo(endpoint: string): PushMessage[] {
  if (!PUSH_DIR) return [];
  return readdirSync(PUSH_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => readFileSync(join(PUSH_DIR, name), 'utf8'))
    // The server may still be writing the newest one: the next look finds it whole
    .filter((text) => text.trimEnd().endsWith('}'))
    .map((text) => JSON.parse(text) as PushMessage)
    .filter((message) => message.endpoint === endpoint);
}

/** What a browser hands to the server when subscribing, with keys that encrypt correctly. */
export function fakePushSubscription(name: string) {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${name}-${Date.now().toString(36)}`,
    keys: { p256dh: point.toString('base64url'), auth: randomBytes(16).toString('base64url') },
    locale: 'de',
  };
}

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** WCAG 2.2 AA violations of what the page shows now, as "label: rule (count) first element". */
export async function axeViolations(page: Page, label: string): Promise<string[]> {
  const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return result.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0].target.join(' ')}`);
}

/** The day in the group's time zone. */
export async function groupToday(request: APIRequestContext, groupId: number): Promise<string> {
  const { effective_timezone } = (await (await request.get(`/api/v1/groups/${groupId}`)).json()) as { effective_timezone: string };
  return new Intl.DateTimeFormat('en-CA', { timeZone: effective_timezone }).format(new Date());
}

export function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Someone without an account. */
export async function addPerson(request: APIRequestContext, groupId: number, name: string): Promise<number> {
  const group = await created<Group>(await request.post(`/api/v1/groups/${groupId}/members`, { data: { display_name: name } }));
  return group.members.find((m) => m.display_name === name)!.user_id;
}

export interface EntryRead {
  id: number;
  version: number;
  title: string;
  total_cents: number;
}

/** An expense: in equal parts unless `data` says otherwise. */
export async function addExpense(
  request: APIRequestContext, groupId: number, payer: number, people: number[], data: { title: string; amount_cents: number } & Record<string, unknown>,
) {
  return created<EntryRead>(await request.post(`/api/v1/groups/${groupId}/expenses`, {
    data: {
      date: await groupToday(request, groupId), currency: 'EUR', category: 'other', method: 'equal',
      payers: [{ user_id: payer, amount_cents: data.amount_cents }], shares: people.map((user_id) => ({ user_id })), ...data,
    },
  }));
}

export async function addPayment(request: APIRequestContext, groupId: number, from: number, to: number, amount_cents: number) {
  return created<EntryRead>(await request.post(`/api/v1/groups/${groupId}/payments`, {
    data: { date: await groupToday(request, groupId), from_user_id: from, to_user_id: to, amount_cents },
  }));
}

export interface RecurringRead {
  id: number;
  version: number;
  next_on: string | null;
}

export async function addRecurring(request: APIRequestContext, groupId: number, payer: number, people: number[], data: Record<string, unknown> = {}) {
  return created<RecurringRead>(await request.post(`/api/v1/groups/${groupId}/recurring`, {
    data: {
      unit: 'month', every: 1, starts_on: addDays(await groupToday(request, groupId), 5), ends_on: null, ...data,
      expense: {
        title: 'Miete', amount_cents: 90000, currency: 'EUR', category: 'rent', method: 'equal',
        payers: [{ user_id: payer, amount_cents: 90000 }], shares: people.map((user_id) => ({ user_id })), ...(data.expense as object | undefined),
      },
    },
  }));
}

/** A smallest picture for a receipt: made in the browser, so that it is a real one. */
export async function receiptPhoto(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [600, 800];
    const draw = canvas.getContext('2d')!;
    draw.fillStyle = '#fff';
    draw.fillRect(0, 0, 600, 800);
    draw.fillStyle = '#333';
    draw.font = '48px sans-serif';
    for (const [index, line] of ['MARKT', 'Brot 4,20', 'Obst 7,90', 'Summe 12,10'].entries()) draw.fillText(line, 60, 120 + index * 110);
    return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
  });
  return Buffer.from(base64, 'base64');
}

/**
 * A group with something of everything: three people, one without an account, expenses of two months in
 * two currencies and in every way of dividing, a payment, and something that comes back.
 */
export async function fillGroup(request: APIRequestContext, groupId: number, me: number, other: number, third: number) {
  const today = await groupToday(request, groupId);
  const all = [me, other, third];
  const add = (payer: number, data: { title: string; amount_cents: number } & Record<string, unknown>, people = all) => addExpense(request, groupId, payer, people, data);
  const groceries = await add(me, { title: 'Wocheneinkauf', amount_cents: 8640, category: 'groceries' });
  const dinner = await add(other, {
    title: 'Abendessen am See', amount_cents: 7450, category: 'eating_out', date: addDays(today, -2), note: 'Mit Trinkgeld',
    method: 'amounts', shares: [{ user_id: me, value: 2650 }, { user_id: other, value: 3000 }, { user_id: third, value: 1800 }],
  });
  const hotel = await add(me, {
    title: 'Hütte in Graubünden', amount_cents: 24000, currency: 'CHF', rate: '1.0652', category: 'travel', date: addDays(today, -33),
    method: 'shares', shares: [{ user_id: me, value: 100 }, { user_id: other, value: 100 }, { user_id: third, value: 50 }],
  });
  const tickets = await add(third, { title: 'Bahnkarten', amount_cents: 5400, category: 'transport', date: addDays(today, -35) }, [other, third]);
  const payment = await addPayment(request, groupId, other, me, 4000);
  const recurring = await addRecurring(request, groupId, me, all);
  return { today, groceries, dinner, hotel, tickets, payment, recurring };
}

/** Set by CI (and local runs) when Dex runs next to the instance; see e2e/oidc/dex.yaml. */
export const OIDC = process.env.E2E_OIDC === '1';

/** Log in on Dex's own page; the browser then returns to the app. */
export async function dexLogin(page: Page, email: string) {
  await page.locator('#login').fill(email);
  await page.locator('#password').fill('password');
  await page.locator('#submit-login').click();
}

/**
 * Both projects (chromium, webkit) run the same tests against the same Dex users:
 * remove accounts that earlier runs linked, and the e2e account's own link.
 */
export async function forgetProviderAccounts(admin: APIRequestContext) {
  const me = (await (await admin.get('/api/v1/auth/me')).json()) as { id: number };
  const users = (await (await admin.get('/api/v1/admin/users')).json()) as { id: number; oidc_linked?: boolean }[];
  for (const user of users.filter((u) => u.oidc_linked)) {
    const response = user.id === me.id
      ? await admin.delete('/api/v1/account/oidc', { data: { password: process.env.E2E_PASSWORD ?? 'e2e-password-123' } })
      : await admin.delete(`/api/v1/admin/users/${user.id}`);
    expect(response.status(), await response.text()).toBe(204);
  }
}
