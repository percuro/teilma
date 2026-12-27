import { expect, test } from '@playwright/test';
import { addExpense, addPayment, addPerson, createGroup, fakePushSubscription, joinByInvite, openSetting, PUSH_DIR, pushesTo } from './helpers';

const NO_PUSH_HERE = /Home-Bildschirm|keine Mitteilungen empfangen/;

test('the profile offers notifications for this device', async ({ page }) => {
  await page.goto('/profile');
  const section = await openSetting(page, /^Mitteilungen/);
  // Browsers with Web Push show the switch; iPhone outside the home-screen app explains how to get it
  await expect(section.getByLabel('Auf diesem Gerät').or(section.getByText(NO_PUSH_HERE))).toBeVisible();
});

test('a test message reaches the device that asked for it', async ({ browser, request }) => {
  test.skip(!PUSH_DIR, 'needs an instance with PUSH_DIR (E2E_PUSH_DIR)');
  const { group } = await createGroup(request);
  const bea = await joinByInvite(browser, request, group.id, 'Bea');
  const device = fakePushSubscription('bea');
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:8000';
  const headers = { 'X-App-CSRF': '1', Origin: base };
  const subscribed = await bea.context.request.post(`${base}/api/v1/account/push-subscription`, { data: device, headers });
  expect(subscribed.status(), await subscribed.text()).toBe(200);

  // Bea sees this device switched on and can send a test
  await bea.page.goto('/profile');
  const section = await openSetting(bea.page, /^Mitteilungen/);
  const toggle = section.getByLabel('Auf diesem Gerät');
  await expect(toggle.or(bea.page.getByText(NO_PUSH_HERE))).toBeVisible();
  if (await toggle.isVisible()) await expect(toggle).toBeChecked();
  await bea.page.getByRole('button', { name: 'Test senden' }).click();
  await expect.poll(() => pushesTo(device.endpoint).length, { timeout: 10_000 }).toBe(1);
  expect(pushesTo(device.endpoint)[0].title).toBe('Mitteilungen funktionieren');

  // What to be told about: for every device of the account
  const kinds = bea.page.getByRole('group', { name: 'Welche Mitteilungen' });
  await kinds.getByLabel('Neue Ausgaben').uncheck();
  await expect(bea.page.getByText('Gespeichert', { exact: true })).toBeVisible();
  await kinds.getByLabel('Wiederkehrendes').uncheck();
  await expect.poll(async () => (await (await bea.context.request.get(`${base}/api/v1/account/notifications`)).json()).settings).toEqual({
    expenses: false,
    changes: true,
    payments: true,
    recurring: false,
  });
  await bea.context.close();
});

test('a new expense and a payment reach whoever takes part, the own entry does not', async ({ browser, request }) => {
  test.skip(!PUSH_DIR, 'needs an instance with PUSH_DIR (E2E_PUSH_DIR)');
  const { group, me } = await createGroup(request);
  const bea = await joinByInvite(browser, request, group.id, 'Bea');
  const nora = await addPerson(request, group.id, 'Nora');
  const device = fakePushSubscription('bea-entries');
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:8000';
  const headers = { 'X-App-CSRF': '1', Origin: base };
  const subscribed = await bea.context.request.post(`${base}/api/v1/account/push-subscription`, { data: device, headers });
  expect(subscribed.status(), await subscribed.text()).toBe(200);
  const beaId = ((await (await bea.context.request.get(`${base}/api/v1/auth/me`)).json()) as { id: number }).id;
  const actor = ((await (await request.get('/api/v1/auth/me')).json()) as { display_name: string }).display_name;

  const pizza = await addExpense(request, group.id, me, [me, beaId], { title: 'Pizza', amount_cents: 2400 });
  await expect.poll(() => pushesTo(device.endpoint).length, { timeout: 10_000 }).toBe(1);
  expect(pushesTo(device.endpoint)[0]).toMatchObject({
    title: 'Neue Ausgabe',
    body: `${actor} hat „Pizza“ eingetragen: 24,00\u00a0€, dein Anteil 12,00\u00a0€.`,
    url: `/g/${group.id}/entries/${pizza.id}`,
    tag: `entry-${pizza.id}`,
  });

  // Without her, and entered by herself: neither is news to her
  await addExpense(request, group.id, me, [me, nora], { title: 'Blumen', amount_cents: 1500 });
  await addExpense(bea.context.request, group.id, beaId, [beaId, me], { title: 'Eis', amount_cents: 800 });
  // A last message marks the end: everything before it has arrived
  const payment = await addPayment(request, group.id, nora, beaId, 500);
  await expect.poll(() => pushesTo(device.endpoint).length, { timeout: 10_000 }).toBe(2);
  expect(pushesTo(device.endpoint).map((m) => m.title)).toEqual(['Neue Ausgabe', 'Zahlung eingetragen']);
  expect(pushesTo(device.endpoint)[1]).toMatchObject({
    body: `${actor} hat eingetragen: 5,00\u00a0€ von Nora an dich.`,
    url: `/g/${group.id}/entries/${payment.id}`,
  });
  await bea.context.close();
});
