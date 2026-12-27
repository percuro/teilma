import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addChild, createHousehold, createList, createTask, householdToday, joinByInvite } from './helpers';

interface Turns {
  assignee_id: number | null;
  rotation: number[];
  version: number;
}

async function turns(request: APIRequestContext, groupId: number, taskId: number): Promise<Turns> {
  const board = (await (await request.get(`/api/v1/groups/${groupId}/board`)).json()) as { tasks: (Turns & { id: number })[] };
  return board.tasks.find((t) => t.id === taskId)!;
}

const toast = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button') });

test('taking turns: the order, someone else doing it for themselves, and who left is skipped', async ({ page, request, browser }) => {
  const { group, me } = await createHousehold(request);
  const myName = group.members[0].display_name;
  const sam = await joinByInvite(browser, request, group.id, 'Sam');
  const samId = ((await (await sam.context.request.get('/api/v1/auth/me')).json()) as { id: number }).id;
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const task = await createTask(request, group.id, {
    list_id: list.id, title: 'Bad putzen', rule: { freq: 'day' }, anchor_on: today, assign_mode: 'rotation', rotation: [me, emma, samId],
  });

  // The order is changed with buttons, never only by dragging
  await page.goto(`/g/${group.id}/tasks/${task.id}`);
  const order = page.getByRole('list', { name: 'Reihenfolge' });
  await order.getByRole('button', { name: 'Sam nach oben' }).click();
  await expect(order.getByRole('listitem').nth(1)).toContainText('Sam');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect.poll(async () => (await turns(request, group.id, task.id)).rotation).toEqual([me, samId, emma]);

  // Sam ticks it off and takes the credit: it was not Sam's turn, so it stays mine
  await sam.page.goto(`/g/${group.id}/today`);
  await sam.page.getByRole('button', { name: `Bad putzen für ${myName} erledigt` }).click();
  await toast(sam.page).getByRole('button', { name: 'Ändern' }).click();
  await sam.page.getByRole('dialog', { name: 'Für wen zählt es?' }).getByRole('button', { name: 'Sam' }).click();
  await expect.poll(async () => {
    const response = await request.get(`/api/v1/groups/${group.id}/distribution`);
    return ((await response.json()) as { completions: { done_by: number }[] }).completions.map((c) => c.done_by);
  }).toEqual([samId]);
  expect((await turns(request, group.id, task.id)).assignee_id).toBe(me);
  await page.goto(`/g/${group.id}/tasks/${task.id}`);
  await expect(page.getByText(`Erledigt jemand anderes, bleibt ${myName} dran.`)).toBeVisible();

  // I do it tomorrow's way: the turn passes on to Sam. Sam leaves: Emma's turn
  const current = await turns(request, group.id, task.id);
  const mine = await request.post(`/api/v1/groups/${group.id}/tasks/${task.id}/done`, { data: { version: current.version } });
  expect(mine.status()).toBe(200);
  expect((await turns(request, group.id, task.id)).assignee_id).toBe(samId);
  expect((await request.patch(`/api/v1/groups/${group.id}/members/${samId}`, { data: { active: false } })).status()).toBe(200);
  expect((await turns(request, group.id, task.id)).assignee_id).toBe(emma);
  await page.goto(`/g/${group.id}/lists/${list.id}`);
  await expect(page.getByRole('button', { name: /Bad putzen.*Emma ist dran/ })).toBeVisible();
  await sam.context.close();
});
