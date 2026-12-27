import { expect, test, type Browser, type APIRequestContext } from '@playwright/test';
import { addExpense, addPerson, createGroup, joinByInvite, openSetting, OTHER_PASSWORD, sheet, uniqueName, type Group } from './helpers';

// An IBAN from the examples of the standard: it belongs to nobody
const IBAN = 'AT611904300234573201';
const base = process.env.E2E_BASE_URL ?? 'http://localhost:8000';
const headers = { 'X-App-CSRF': '1', Origin: base };

/** Two accounts in one group; Mika paid, so the e2e account owes them half. */
async function owingToMika(browser: Browser, request: APIRequestContext, cents = 5000) {
  const { group, me } = await createGroup(request);
  const mika = await joinByInvite(browser, request, group.id, 'Mika');
  const { members } = (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as Group;
  const mikaId = members.find((m) => m.display_name === 'Mika')!.user_id;
  await addExpense(request, group.id, mikaId, [me, mikaId], { title: 'Konzertkarten', amount_cents: cents });
  return { group, me, mika, mikaId };
}

test('paying someone back: the code, the details to copy, and writing it down', async ({ browser, page, request }) => {
  const { group, me, mika, mikaId } = await owingToMika(browser, request);

  // Mika says where the money should go: with the password, so that nobody else can enter an IBAN
  await mika.page.goto('/profile');
  const payout = await openSetting(mika.page, /^Zahlungsdaten/);
  await payout.getByLabel('IBAN', { exact: true }).fill('AT61 1904 3002 3457 3202');
  await payout.getByLabel('Kontoinhaber').fill('Mika Muster');
  await payout.getByLabel('PayPal.me-Name').fill('mikamuster');
  await payout.getByLabel('Dein Passwort').fill(OTHER_PASSWORD);
  await payout.getByRole('button', { name: 'Speichern' }).click();
  await expect(payout.getByText(/^Diese IBAN stimmt nicht/)).toBeVisible();
  await payout.getByLabel('IBAN', { exact: true }).fill('AT61 1904 3002 3457 3201');
  await payout.getByRole('button', { name: 'Speichern' }).click();
  await expect(mika.page.getByRole('status').filter({ hasText: 'Zahlungsdaten gespeichert' })).toBeVisible();

  await page.goto(`/g/${group.id}/balances`);
  await page.getByRole('button', { name: /Du an Mika/ }).click();
  const settle = page.getByRole('dialog', { name: 'Zahlung an Mika' });
  await expect(settle.getByRole('img', { name: 'GiroCode über € 25,00 an Mika' })).toBeVisible();
  await expect(settle).toContainText('AT61 1904 3002 3457 3201');
  await expect(settle).toContainText('Mika Muster');
  await expect(settle).toContainText('Zuletzt geändert am');
  await expect(settle.getByRole('link', { name: 'Mit PayPal zahlen' })).toHaveAttribute('href', 'https://paypal.me/mikamuster/25EUR');
  await expect(settle.getByRole('button', { name: 'IBAN kopieren' })).toBeVisible();
  // Nothing of it stays on this device
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(IBAN);

  await settle.getByRole('link', { name: '€ 25,00 als bezahlt eintragen' }).click();
  await expect(page.getByLabel('Wer hat gezahlt?')).toHaveValue(String(me));
  await expect(page.getByLabel('An wen?')).toHaveValue(String(mikaId));
  await expect(page.getByLabel('Betrag', { exact: true })).toHaveValue('25');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Zahlung eingetragen' })).toBeVisible();
  await expect(page.getByText('Alles ausgeglichen')).toBeVisible();
  // The payment is part of the figures, otherwise they would not add up to 0
  const everyone = page.getByRole('main').getByRole('listitem');
  await expect(everyone.filter({ hasText: /zurückgezahlt €\s25,00/ })).toHaveCount(1);
  await expect(everyone.filter({ hasText: 'Mika' })).toContainText(/zurückbekommen €\s25,00/);

  // Nothing owed, nothing to see
  expect((await request.get(`/api/v1/groups/${group.id}/payout/${mikaId}`)).status()).toBe(404);
  await mika.context.close();
});

test('where the money goes is only shown to whoever owes it', async ({ browser, page, request }) => {
  const { group, me, mika, mikaId } = await owingToMika(browser, request);
  const saved = await mika.context.request.put(`${base}/api/v1/account/payout`, { data: { iban: IBAN, holder: 'Mika Muster', password: OTHER_PASSWORD }, headers });
  expect(saved.status(), await saved.text()).toBe(200);
  const nora = await joinByInvite(browser, request, group.id, 'Nora');
  expect((await nora.context.request.get(`${base}/api/v1/groups/${group.id}/payout/${mikaId}`)).status()).toBe(404);
  const mine = await request.get(`/api/v1/groups/${group.id}/payout/${mikaId}`);
  expect(mine.status()).toBe(200);
  expect(mine.headers()['cache-control']).toContain('no-store');
  // Not in what everyone in the group can read
  for (const path of ['', '/balances', '/audit', '/export.json']) {
    expect(await (await request.get(`/api/v1/groups/${group.id}${path}`)).text(), path).not.toContain(IBAN);
  }

  // Whoever is owed money but said nothing is asked to; whoever pays is told
  await mika.context.request.delete(`${base}/api/v1/account/payout`, { headers });
  await mika.page.goto(`/g/${group.id}/balances`);
  await mika.page.getByRole('button', { name: / an dich/ }).click();
  await mika.page.getByRole('link', { name: 'Zahlungsdaten hinterlegen' }).click();
  await expect(sheet(mika.page).getByLabel('IBAN', { exact: true })).toBeVisible();
  await page.goto(`/g/${group.id}/balances?open=${me}-${mikaId}`);
  await expect(sheet(page)).toContainText('Mika hat nicht hinterlegt, wohin das Geld soll.');
  await nora.context.close();
  await mika.context.close();
});

test('as few payments as possible, or everyone to whom they owe', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  const lea = await addPerson(request, group.id, 'Lea');
  // Jonas owes the e2e account, which owes Lea the same: Jonas can pay Lea directly
  await addExpense(request, group.id, me, [jonas], { title: 'Karten', amount_cents: 3000 });
  await addExpense(request, group.id, lea, [me], { title: 'Buch', amount_cents: 3000 });
  await page.goto(`/g/${group.id}/balances`);
  await expect(page.getByText('Du bist quitt')).toBeVisible();
  await expect(page.getByRole('button', { name: /Jonas → Lea/ })).toContainText('€ 30,00');

  await page.goto(`/g/${group.id}/settings`);
  const simplify = await openSetting(page, /^Zahlungen zusammenfassen/);
  await simplify.getByRole('checkbox').click();
  await expect.poll(async () => ((await (await request.get(`/api/v1/groups/${group.id}`)).json()) as { simplify: boolean }).simplify).toBe(false);
  await page.goto(`/g/${group.id}/balances`);
  await expect(page.getByRole('button', { name: /Jonas an dich/ })).toContainText('€ 30,00');
  await expect(page.getByRole('button', { name: /Du an Lea/ })).toContainText('€ 30,00');
});

test('the start page adds up the groups, each currency for itself', async ({ browser, request }) => {
  const { group, me, mika, mikaId } = await owingToMika(browser, request, 8000);
  const second = await mika.context.request.post(`${base}/api/v1/groups`, { data: { name: uniqueName('Zürich'), currency: 'CHF' }, headers });
  expect(second.status(), await second.text()).toBe(201);
  const zurich = (await second.json()) as Group;
  const person = await mika.context.request.post(`${base}/api/v1/groups/${zurich.id}/members`, { data: { display_name: 'Urs' }, headers });
  const urs = ((await person.json()) as Group).members.find((m) => m.display_name === 'Urs')!.user_id;
  const expense = await mika.context.request.post(`${base}/api/v1/groups/${zurich.id}/expenses`, {
    data: {
      date: new Date().toISOString().slice(0, 10), title: 'Zugfahrt', category: 'transport', amount_cents: 6000, currency: 'CHF', method: 'equal',
      payers: [{ user_id: urs, amount_cents: 6000 }], shares: [{ user_id: urs }, { user_id: mikaId }],
    },
    headers,
  });
  expect(expense.status(), await expense.text()).toBe(201);
  await mika.page.goto('/');
  const main = mika.page.getByRole('main');
  await expect(main.getByRole('link', { name: new RegExp(`^${group.name}`) })).toContainText('bekommst € 40,00');
  await expect(main.getByRole('link', { name: new RegExp(`^${zurich.name}`) })).toContainText('schuldest CHF 30,00');
  const overview = (await (await mika.context.request.get(`${base}/api/v1/overview`)).json()) as { people: { user_id: number; group_ids: number[] }[] };
  expect(overview.people.find((p) => p.user_id === me)?.group_ids).toEqual([group.id]);
  await mika.context.close();
});
