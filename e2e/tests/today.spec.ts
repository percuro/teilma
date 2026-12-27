import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addDays, createHousehold, createList, createTask, householdToday, type TaskRead } from './helpers';

interface BoardTask extends TaskRead {
  series_due: string | null;
  status: string;
}

async function boardTask(request: APIRequestContext, groupId: number, taskId: number): Promise<BoardTask> {
  const board = (await (await request.get(`/api/v1/groups/${groupId}/board`)).json()) as { tasks: BoardTask[] };
  return board.tasks.find((t) => t.id === taskId)!;
}

async function log(request: APIRequestContext, groupId: number) {
  const response = await request.get(`/api/v1/groups/${groupId}/distribution`);
  return ((await response.json()) as { completions: { kind: string; done_on: string }[] }).completions;
}

const toast = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button') });
const more = (page: Page) => page.getByRole('region', { name: 'Mehr' });

test('skip: the next date comes, nothing counts as done, and undo brings it back', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const task = await createTask(request, group.id, { list_id: list.id, title: 'Müll raus', rule: { freq: 'week' }, anchor_on: today });

  await page.goto(`/g/${group.id}/tasks/${task.id}`);
  await more(page).getByRole('button', { name: 'Aussetzen' }).click();
  await expect(toast(page)).toContainText('Ausgesetzt');
  await expect.poll(async () => (await boardTask(request, group.id, task.id)).due_on).toBe(addDays(today, 7));
  expect((await log(request, group.id)).map((c) => c.kind)).toEqual(['skipped']);
  // Skipping counts for nobody
  const shares = (await (await request.get(`/api/v1/groups/${group.id}/distribution`)).json()).shares as { done: number }[];
  expect(shares.every((s) => s.done === 0)).toBe(true);

  await toast(page).getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await boardTask(request, group.id, task.id)).due_on).toBe(today);
  expect(await log(request, group.id)).toEqual([]);
});

test('postpone: only this time, a fixed series keeps its beat', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const weekly = await createTask(request, group.id, { list_id: list.id, title: 'Bad putzen', rule: { freq: 'week' }, anchor_on: today });
  const once = await createTask(request, group.id, { list_id: list.id, title: 'Vorhänge waschen', due_on: today });

  await page.goto(`/g/${group.id}/tasks/${weekly.id}`);
  await more(page).getByRole('group', { name: 'Verschieben' }).getByRole('button', { name: 'Morgen' }).click();
  await expect(page.getByRole('status').getByText(/^Verschoben auf/)).toBeVisible();
  await expect.poll(async () => (await boardTask(request, group.id, weekly.id)).due_on).toBe(addDays(today, 1));
  const moved = await boardTask(request, group.id, weekly.id);
  expect(moved.series_due).toBe(today);

  // Done tomorrow as postponed: the next date is the series' next one, a week after the first
  const done = await request.post(`/api/v1/groups/${group.id}/tasks/${weekly.id}/done`, { data: { version: moved.version } });
  expect(done.status()).toBe(200);
  expect(((await done.json()) as { task: TaskRead }).task.due_on).toBe(addDays(today, 7));

  // Any day by date, here for a one-off task
  await page.goto(`/g/${group.id}/tasks/${once.id}`);
  const later = addDays(today, 10);
  await more(page).locator('input[type="date"]').last().fill(later);
  await more(page).getByRole('button', { name: 'Verschieben', exact: true }).click();
  await expect.poll(async () => (await boardTask(request, group.id, once.id)).due_on).toBe(later);
  await page.goto(`/g/${group.id}/today`);
  await expect(page.getByRole('region', { name: /^Heute \d+$/ })).toBeHidden();
  await expect(page.getByText('Vorhänge waschen')).toBeHidden();
});

test('done on an earlier day counts for that day', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Garten');
  const task = await createTask(request, group.id, {
    list_id: list.id, title: 'Rasen mähen', rule: { freq: 'week', base: 'floating' }, anchor_on: addDays(today, -3),
  });

  await page.goto(`/g/${group.id}/tasks/${task.id}`);
  await more(page).getByLabel('Erledigt am').fill(addDays(today, -2));
  await more(page).getByRole('button', { name: 'Schon früher erledigt' }).click();
  await expect.poll(async () => (await log(request, group.id)).map((c) => c.done_on)).toEqual([addDays(today, -2)]);
  // Counted from when it was done: a week after that day
  expect((await boardTask(request, group.id, task.id)).due_on).toBe(addDays(today, 5));
});
