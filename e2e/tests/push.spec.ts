import { expect, test } from '@playwright/test';
import { createHousehold, createList, createTask, fakePushSubscription, householdToday, joinByInvite, openSetting, PUSH_DIR, pushesTo } from './helpers';

const NO_PUSH_HERE = /Home-Bildschirm|keine Mitteilungen empfangen/;

test('the profile offers notifications for this device', async ({ page }) => {
  await page.goto('/profile');
  const section = await openSetting(page, /^Benachrichtigungen/);
  // Browsers with Web Push show the switch; iPhone outside the home-screen app explains how to get it
  await expect(section.getByLabel('Auf diesem Gerät').or(section.getByText(NO_PUSH_HERE))).toBeVisible();
});

test('a test message reaches the device that asked for it', async ({ browser, request }) => {
  test.skip(!PUSH_DIR, 'needs an instance with PUSH_DIR (E2E_PUSH_DIR)');
  const { group } = await createHousehold(request);
  const bea = await joinByInvite(browser, request, group.id, 'Bea');
  const device = fakePushSubscription('bea');
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:8000';
  const headers = { 'X-App-CSRF': '1', Origin: base };
  const subscribed = await bea.context.request.post(`${base}/api/v1/account/push-subscription`, { data: device, headers });
  expect(subscribed.status(), await subscribed.text()).toBe(200);

  // Bea sees this device switched on and can send a test
  await bea.page.goto('/profile');
  const section = await openSetting(bea.page, /^Benachrichtigungen/);
  const toggle = section.getByLabel('Auf diesem Gerät');
  await expect(toggle.or(bea.page.getByText(NO_PUSH_HERE))).toBeVisible();
  if (await toggle.isVisible()) await expect(toggle).toBeChecked();
  await bea.page.getByRole('button', { name: 'Test senden' }).click();
  await expect.poll(() => pushesTo(device.endpoint).length, { timeout: 10_000 }).toBe(1);
  expect(pushesTo(device.endpoint)[0].title).toBe('Benachrichtigungen funktionieren');

  // Which reminders, and when: for every device of the account
  const reminders = bea.page.getByRole('group', { name: 'Welche Erinnerungen' });
  await reminders.getByLabel('Wenn mir jemand eine Aufgabe gibt').uncheck();
  await expect(bea.page.getByText('Gespeichert', { exact: true })).toBeVisible();
  await reminders.getByLabel('Uhrzeit').selectOption('6');
  await expect.poll(async () => (await (await bea.context.request.get(`${base}/api/v1/account/notifications`)).json()).settings).toMatchObject({
    assigned: false,
    digest_hour: 6,
    digest: true,
  });
  await bea.context.close();
});

test('a task given to someone reaches them, the turn passing on does not', async ({ browser, request }) => {
  test.skip(!PUSH_DIR, 'needs an instance with PUSH_DIR (E2E_PUSH_DIR)');
  const { group, me } = await createHousehold(request);
  const bea = await joinByInvite(browser, request, group.id, 'Bea');
  const device = fakePushSubscription('bea-given');
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:8000';
  const headers = { 'X-App-CSRF': '1', Origin: base };
  const subscribed = await bea.context.request.post(`${base}/api/v1/account/push-subscription`, { data: device, headers });
  expect(subscribed.status(), await subscribed.text()).toBe(200);
  const beaId = ((await (await bea.context.request.get(`${base}/api/v1/auth/me`)).json()) as { id: number }).id;
  const list = await createList(request, group.id, 'Wohnung');

  const bins = await createTask(request, group.id, { list_id: list.id, title: 'Müll rausbringen', assign_mode: 'person', assignee_id: beaId });
  await expect.poll(() => pushesTo(device.endpoint).length, { timeout: 10_000 }).toBe(1);
  const [given] = pushesTo(device.endpoint);
  expect(given.title).toBe('Neue Aufgabe für dich');
  expect(given.body).toContain('„Müll rausbringen“ gegeben');
  expect(given.url).toBe(`/g/${group.id}/tasks/${bins.id}`);

  // Taking turns: joining is news, the turn passing on after a tick is not
  const today = await householdToday(request, group.id);
  const bath = await createTask(request, group.id, {
    list_id: list.id, title: 'Bad putzen', rule: { freq: 'week' }, anchor_on: today, assign_mode: 'rotation', rotation: [me, beaId],
  });
  const done = await request.post(`/api/v1/groups/${group.id}/tasks/${bath.id}/done`, { data: { version: bath.version } });
  expect(done.status(), await done.text()).toBe(200);
  expect(((await done.json()) as { task: { assignee_id: number } }).task.assignee_id).toBe(beaId);
  // A last message marks the end: everything before it has arrived
  await createTask(request, group.id, { list_id: list.id, title: 'Fenster putzen', assign_mode: 'person', assignee_id: beaId });
  await expect.poll(() => pushesTo(device.endpoint).length, { timeout: 10_000 }).toBe(3);
  expect(pushesTo(device.endpoint).map((m) => m.body)).toEqual([
    expect.stringContaining('„Müll rausbringen“'),
    expect.stringContaining('in die Reihe für „Bad putzen“'),
    expect.stringContaining('„Fenster putzen“'),
  ]);
  await bea.context.close();
});
