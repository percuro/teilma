import { expect, request as newRequest, test } from '@playwright/test';
import {
  addChild, addDays, axeViolations, closeSheet, confirmDialog, createHousehold, createList, createTask, fakePushSubscription, householdToday,
  joinByInvite, openSetting, PUSH_DIR,
} from './helpers';

const compact = (iso: string) => iso.replaceAll('-', '');

test('the tasks as a calendar: an address to subscribe to, closed again when its key is revoked', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  await createTask(request, group.id, { list_id: list.id, title: 'Müll raus', rule: { freq: 'week' }, anchor_on: today, assign_mode: 'person', assignee_id: me });
  await createTask(request, group.id, { list_id: list.id, title: 'Zimmer aufräumen', due_on: today, assign_mode: 'person', assignee_id: emma });

  await page.goto('/profile');
  const section = await openSetting(page, /^Kalender/);
  const create = section.getByRole('button', { name: 'Kalender-Adresse erstellen' });
  await expect(create).toBeVisible();
  // The e2e account is in many households: the one of this test
  if (await section.getByLabel('Haushalt').count()) await section.getByLabel('Haushalt').selectOption({ label: group.name });
  await create.click();
  const field = section.getByLabel('Adresse des Kalenders');
  await expect(field).toHaveValue(new RegExp(`/api/v1/groups/${group.id}/tasks\\.ics\\?key=ak_[\\w-]+&lang=de$`));
  await expect(section.getByRole('link', { name: 'Im Kalender öffnen' })).toHaveAttribute('href', /^webcal:\/\/.+tasks\.ics\?key=ak_/);
  expect(await axeViolations(page, 'profile with a calendar address')).toEqual([]);
  const url = await field.inputValue();

  // A calendar app: no cookie, no header, only the address
  const calendarApp = await newRequest.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: {} });
  const feed = await calendarApp.get(url);
  expect(feed.status()).toBe(200);
  expect(feed.headers()['content-type']).toBe('text/calendar; charset=utf-8');
  const text = await feed.text();
  expect(text).toContain(`NAME:Aufgaben (${group.name})`);
  expect(text).toContain('SUMMARY:Müll raus');
  // Today and, as it repeats, the weeks after
  expect(text).toContain(`DTSTART;VALUE=DATE:${compact(today)}`);
  expect(text).toContain(`DTSTART;VALUE=DATE:${compact(addDays(today, 7))}`);
  expect(text).toContain(`DTSTART;VALUE=DATE:${compact(addDays(today, 56))}`);
  expect(text).not.toContain(`DTSTART;VALUE=DATE:${compact(addDays(today, 63))}`);
  // Only what is mine
  expect(text).not.toContain('Zimmer aufräumen');
  // The address opens nothing else
  const board = await calendarApp.get(url.replace('/tasks.ics', '/board'));
  expect([401, 403]).toContain(board.status());

  // The address is shown this once: not again when the sheet is opened anew
  await closeSheet(page);
  await openSetting(page, /^Kalender/);
  await expect(create).toBeVisible();
  await expect(field).toHaveCount(0);
  await closeSheet(page);
  // Its key is listed with the others, and revoked there
  const keys = await openSetting(page, /^Schlüssel für andere Apps/);
  const rows = keys.getByRole('listitem').filter({ hasText: 'Aufgaben als Kalender' });
  await expect(rows.first()).toBeVisible();
  const row = (await rows.count()) > 1 ? rows.filter({ hasText: group.name }) : rows;
  await row.getByRole('button', { name: 'Widerrufen' }).click();
  await confirmDialog(page, 'Widerrufen');
  await expect(row).toHaveCount(0);
  expect((await calendarApp.get(url)).status()).toBe(401);
  await calendarApp.dispose();
});

test('the daily reminder can include what is due for a member without a login', async ({ browser, request }) => {
  test.skip(!PUSH_DIR, 'needs an instance with PUSH_DIR (E2E_PUSH_DIR)');
  const { group } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const bea = await joinByInvite(browser, request, group.id, 'Bea');
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:8000';
  const headers = { 'X-App-CSRF': '1', Origin: base };
  const subscribed = await bea.context.request.post(`${base}/api/v1/account/push-subscription`, { data: fakePushSubscription('bea-child'), headers });
  expect(subscribed.status(), await subscribed.text()).toBe(200);
  const settings = async () => (await (await bea.context.request.get(`${base}/api/v1/account/notifications`)).json()).settings;

  await bea.page.goto('/profile');
  await openSetting(bea.page, /^Benachrichtigungen/);
  const reminders = bea.page.getByRole('group', { name: 'Welche Erinnerungen' });
  const forEmma = reminders.getByLabel('Auch was für Emma fällig ist');
  await expect(forEmma).not.toBeChecked();
  await forEmma.check();
  await expect(bea.page.getByText('Gespeichert', { exact: true })).toBeVisible();
  await expect.poll(settings).toMatchObject({ digest_for: [emma] });
  expect(await axeViolations(bea.page, 'profile with the reminder for a child')).toEqual([]);
  // It stays after loading again, and goes with the daily reminder
  await bea.page.reload();
  await expect(forEmma).toBeChecked();
  await reminders.getByLabel('Einmal am Tag: was heute für mich fällig ist').uncheck();
  await expect(forEmma).toBeDisabled();
  await bea.context.close();
});
