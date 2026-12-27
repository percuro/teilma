import { expect, request as newRequest, test } from '@playwright/test';
import { axeViolations, confirmDialog, createHousehold, createList, createTask, householdToday, openSetting, uniqueName } from './helpers';

test('a key that may tick off sets the state of a task from outside, and the app shows it', async ({ page, request, baseURL }) => {
  const { group, me } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const task = await createTask(request, group.id, { list_id: list.id, title: 'Müll raus', due_on: today, assign_mode: 'person', assignee_id: me });

  await page.goto('/profile');
  const section = await openSetting(page, /^Schlüssel für andere Apps/);
  await section.getByRole('button', { name: 'Neuen Schlüssel erstellen' }).click();
  await section.getByLabel('Wofür?').fill(uniqueName('Startseite'));
  if (await section.getByLabel('Haushalt').count()) await section.getByLabel('Haushalt').selectOption({ label: group.name });
  await section.getByLabel('Darf auch abhaken').check();
  await section.getByRole('button', { name: 'Schlüssel erstellen' }).click();
  const key = await section.getByLabel('Der neue Schlüssel').inputValue();
  await expect(section.getByRole('listitem').first()).toContainText('liest die Aufgaben, hakt ab');

  const otherApp = await newRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { Authorization: `Bearer ${key}` } });
  const address = `/api/v1/groups/${group.id}/tasks/${task.id}/ticks/${today}`;
  for (let time = 0; time < 2; time += 1) {
    const answer = await otherApp.put(address, { data: {} });
    expect(await answer.json()).toMatchObject({ done: true, name: group.members[0].display_name });
  }
  await page.goto(`/g/${group.id}/today`);
  await expect(page.getByRole('region', { name: /^Heute erledigt 1$/ })).toContainText('Müll raus');
  expect((await otherApp.delete(address)).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole('region', { name: /^Heute 1$/ })).toContainText('Müll raus');
  await otherApp.dispose();
});

test('a key for another app reads what is due today, and nothing after it is revoked', async ({ page, request, baseURL }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  await createTask(request, group.id, { list_id: list.id, title: 'Müll raus', due_on: today });
  const label = uniqueName('Startseite');

  await page.goto('/profile');
  const section = await openSetting(page, /^Schlüssel für andere Apps/);
  await section.getByRole('button', { name: 'Neuen Schlüssel erstellen' }).click();
  await section.getByLabel('Wofür?').fill(label);
  if (await section.getByLabel('Haushalt').count()) await section.getByLabel('Haushalt').selectOption({ label: group.name });
  await section.getByRole('button', { name: 'Schlüssel erstellen' }).click();
  const field = section.getByLabel('Der neue Schlüssel');
  await expect(field).toHaveValue(/^ak_/);
  expect(await axeViolations(page, 'profile with a new key')).toEqual([]);
  const key = await field.inputValue();

  // Another app: no cookie, no CSRF header
  const otherApp = await newRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: {} });
  const day = await otherApp.get(`/api/v1/groups/${group.id}/today`, { headers: { Authorization: `Bearer ${key}` } });
  expect(day.status()).toBe(200);
  expect(await day.json()).toMatchObject({ date: today, due: [{ title: 'Müll raus', list: 'Wohnung', overdue_days: 0 }] });
  const board = await otherApp.get(`/api/v1/groups/${group.id}/board`, { headers: { Authorization: `Bearer ${key}` } });
  expect(board.status()).toBe(403);

  await section.getByRole('button', { name: 'Fertig' }).click();
  await expect(field).toHaveCount(0);
  // The list learns of the use when it is loaded again
  await page.reload();
  const row = section.getByRole('listitem').filter({ hasText: label });
  await expect(row).toContainText('zuletzt benutzt am');
  await row.getByRole('button', { name: 'Widerrufen' }).click();
  await confirmDialog(page, 'Widerrufen');
  await expect(row).toHaveCount(0);
  const refused = await otherApp.get(`/api/v1/groups/${group.id}/today`, { headers: { Authorization: `Bearer ${key}` } });
  expect(refused.status()).toBe(401);
  await otherApp.dispose();
});
