import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addChild, createHousehold, createList, createTask, householdToday, joinByInvite } from './helpers';

interface Completion {
  task_title: string;
  kind: string;
  done_by: number | null;
  recorded_by: number | null;
}

async function log(request: APIRequestContext, groupId: number): Promise<Completion[]> {
  const response = await request.get(`/api/v1/groups/${groupId}/distribution`);
  return ((await response.json()) as { completions: Completion[] }).completions;
}

/** A part of a page by its label, which ends with how many it holds: "Heute 3" (not "Heute erledigt 1"). */
const section = (page: Page, name: string) => page.getByRole('region', { name: new RegExp(`^${name} \\d+$`) });
const toast = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button') });

test('ticking off, undo, and the turn passes on', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const task = await createTask(request, group.id, {
    list_id: list.id, title: 'Bad putzen', rule: { freq: 'week' }, anchor_on: today, assign_mode: 'rotation', rotation: [me, emma],
  });

  await page.goto(`/g/${group.id}/today`);
  const due = section(page, 'Heute');
  await expect(due.getByRole('button', { name: /^Bad putzen.*jeden/ })).toContainText('ich');
  await due.getByRole('button', { name: 'Bad putzen erledigt' }).click();
  // Done: next week, so no longer today
  await expect(section(page, 'Heute')).toBeHidden();
  await toast(page).getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.getByRole('status').getByText('Rückgängig gemacht')).toBeVisible();
  await expect(section(page, 'Heute').getByRole('button', { name: 'Bad putzen erledigt' })).toBeVisible();
  await expect.poll(async () => (await log(request, group.id)).length).toBe(0);

  await section(page, 'Heute').getByRole('button', { name: 'Bad putzen erledigt' }).click();
  await expect.poll(async () => (await log(request, group.id)).length).toBe(1);
  const board = await (await request.get(`/api/v1/groups/${group.id}/board`)).json();
  expect(board.tasks.find((t: { id: number }) => t.id === task.id).assignee_id).toBe(emma);
});

test('ticked off for a child, it counts for the child; "Change" gives the credit to someone else', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Kinder');
  await createTask(request, group.id, { list_id: list.id, title: 'Zimmer aufräumen', due_on: today, assign_mode: 'person', assignee_id: emma });
  await createTask(request, group.id, { list_id: list.id, title: 'Hausübung', due_on: today, assign_mode: 'person', assignee_id: emma });

  await page.goto(`/g/${group.id}/lists/${list.id}`);
  await page.getByRole('button', { name: 'Zimmer aufräumen für Emma erledigt' }).click();
  await expect(toast(page)).toContainText('Erledigt für Emma');
  await expect.poll(async () => (await log(request, group.id)).map((c) => [c.done_by, c.recorded_by])).toEqual([[emma, me]]);

  await page.getByRole('button', { name: 'Hausübung für Emma erledigt' }).click();
  await toast(page).getByRole('button', { name: 'Ändern' }).click();
  const sheet = page.getByRole('dialog', { name: 'Für wen zählt es?' });
  await sheet.getByRole('button', { name: group.members[0].display_name }).click();
  await expect(sheet).toBeHidden();
  await expect
    .poll(async () => (await log(request, group.id)).map((c) => [c.task_title, c.done_by]))
    .toEqual([['Hausübung', me], ['Zimmer aufräumen', emma]]);
});

test('a list: one line adds a task, the sheet makes one that repeats in turns', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  await addChild(request, group.id, 'Emma');
  const list = await createList(request, group.id, 'Küche');

  await page.goto(`/g/${group.id}/lists`);
  await page.getByRole('link', { name: /Küche/ }).click();
  await page.getByLabel('Aufgabe hinzufügen').fill('Gewürzregal ausmisten');
  await page.getByLabel('Aufgabe hinzufügen').press('Enter');
  await expect(page.getByRole('button', { name: /Gewürzregal ausmisten.*irgendwann/ })).toBeVisible();
  await expect(page.getByLabel('Aufgabe hinzufügen')).toHaveValue('');

  await page.getByRole('link', { name: 'Aufgabe mit Wiederholung' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Neue Aufgabe' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: /^Liste/ })).toHaveValue(String(list.id));
  await page.getByLabel('Was', { exact: true }).fill('Kühlschrank auswischen');
  await page.getByRole('group', { name: 'Wie oft' }).getByRole('button', { name: 'Wöchentlich' }).click();
  await page.getByRole('group', { name: 'Abstand' }).getByRole('button', { name: 'Abstand vergrößern' }).click();
  await expect(page.locator('.rule-says')).toContainText(/^Alle 2 Wochen am \w+\. Bleibt im Takt/);
  await expect(page.getByRole('list', { name: 'Nächste Termine' }).getByRole('listitem')).toHaveCount(3);
  await page.getByRole('group', { name: 'Wovon der nächste Termin abhängt' }).getByRole('button', { name: 'Ab Erledigung' }).click();
  await expect(page.locator('.rule-says')).toContainText('2 Wochen nach Erledigung');
  await page.getByRole('group', { name: 'Wer es macht' }).getByRole('button', { name: 'Reihum' }).click();
  const order = page.getByRole('list', { name: 'Reihenfolge' });
  await expect(order.getByRole('listitem')).toHaveCount(2);
  await order.getByRole('button', { name: 'Emma ist als Nächstes dran' }).click();
  await expect(page.getByText('Erledigt jemand anderes, bleibt Emma dran.')).toBeVisible();
  await page.getByRole('button', { name: 'Speichern' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Küche' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Kühlschrank auswischen.*2 Wochen nach Erledigung.*Emma ist dran/ })).toBeVisible();
});

test('without a connection, ticks wait on the device, survive a reload and are sent once', async ({ page, request, context }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Keller');
  for (const title of ['Waschmaschine leeren', 'Katzenklo', 'Pflanzen gießen']) {
    await createTask(request, group.id, { list_id: list.id, title, rule: { freq: 'day' }, anchor_on: today });
  }
  await page.goto(`/g/${group.id}/today`);
  await expect(section(page, 'Heute').getByRole('listitem')).toHaveCount(3);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('app:cache')?.includes('Katzenklo') ?? false)).toBe(true);

  await context.setOffline(true);
  for (const title of ['Waschmaschine leeren', 'Katzenklo', 'Pflanzen gießen']) {
    await page.getByRole('button', { name: `${title} erledigt` }).click();
  }
  await expect(page.getByText('3 Haken warten auf Verbindung.')).toBeVisible();
  // Daily: done for today, due again tomorrow
  await expect(section(page, 'Heute')).toBeHidden();
  await expect(section(page, 'Bald').getByRole('listitem')).toHaveCount(3);
  await page.reload();
  await expect(page.getByText('3 Haken warten auf Verbindung.')).toBeVisible();
  await expect(section(page, 'Heute')).toBeHidden();

  await context.setOffline(false);
  await expect(page.getByText(/Haken warte[nt] auf Verbindung/)).toBeHidden({ timeout: 30_000 });
  expect((await log(request, group.id)).map((c) => c.task_title).sort()).toEqual(['Katzenklo', 'Pflanzen gießen', 'Waschmaschine leeren']);
  await page.reload();
  await expect(section(page, 'Bald').getByRole('listitem')).toHaveCount(3);
});

test('two devices tick off the same task: it counts once, and the late one is told', async ({ page, request, context, browser }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  await createTask(request, group.id, { list_id: list.id, title: 'Müll raus', due_on: today });
  const sam = await joinByInvite(browser, request, group.id, 'Sam');

  await page.goto(`/g/${group.id}/today`);
  await expect(page.getByRole('button', { name: 'Müll raus erledigt' })).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Müll raus erledigt' }).click();
  await expect(page.getByText('1 Haken wartet auf Verbindung.')).toBeVisible();

  await sam.page.goto(`/g/${group.id}/today`);
  await sam.page.getByRole('button', { name: 'Müll raus erledigt' }).click();
  await expect.poll(async () => (await log(request, group.id)).length).toBe(1);

  await context.setOffline(false);
  await expect(page.getByText('„Müll raus“ hat schon Sam erledigt.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Haken wartet auf Verbindung/)).toBeHidden();
  expect(await log(request, group.id)).toHaveLength(1);
  await sam.context.close();
});
