import { expect, test } from '@playwright/test';
import { addChild, anonymousPage, axeViolations, createHousehold, createList, createTask, fillAccount, householdToday, uniqueUsername } from './helpers';

test('a child without an account: ticked off for them, later they take their place over with a link', async ({ page, request, browser }) => {
  const { group, me } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Kinder');
  await createTask(request, group.id, { list_id: list.id, title: 'Zimmer aufräumen', due_on: today, assign_mode: 'person', assignee_id: emma });
  await createTask(request, group.id, { list_id: list.id, title: 'Hausübung', due_on: today, assign_mode: 'person', assignee_id: emma });

  await page.goto(`/g/${group.id}/today`);
  await page.getByRole('button', { name: 'Zimmer aufräumen für Emma erledigt' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Erledigt für Emma' })).toBeVisible();

  const link = await request.post(`/api/v1/groups/${group.id}/members/${emma}/invite`);
  expect(link.status()).toBe(201);
  const { url } = (await link.json()) as { url: string };

  // Emma opens the personal link: the page says whose place it is, the name is filled in
  const child = await anonymousPage(browser);
  await child.page.goto(url);
  await expect(child.page.getByRole('heading', { level: 1, name: /als Emma$/ })).toBeVisible();
  await expect(child.page.getByLabel('Dein Name')).toHaveValue('Emma');
  expect(await axeViolations(child.page, 'take over')).toEqual([]);
  await fillAccount(child.page, 'Emma', uniqueUsername());
  await child.page.getByRole('button', { name: 'Zugang anlegen und Platz übernehmen' }).click();
  await expect(child.page.getByRole('navigation', { name: 'Bereiche' })).toBeVisible();

  // Her tasks and what was done for her are hers now
  const meId = ((await (await child.context.request.get('/api/v1/auth/me')).json()) as { id: number }).id;
  expect(meId).toBe(emma);
  await child.page.goto(`/g/${group.id}/today`);
  await expect(child.page.getByRole('button', { name: 'Hausübung erledigt' })).toBeVisible();
  const shares = (await (await request.get(`/api/v1/groups/${group.id}/distribution`)).json()).shares as { user_id: number; done: number }[];
  expect(shares).toEqual([{ user_id: me, done: 0 }, { user_id: emma, done: 1 }]);
  const members = (await (await request.get(`/api/v1/groups/${group.id}`)).json()).members as { user_id: number; placeholder: boolean }[];
  expect(members.find((m) => m.user_id === emma)!.placeholder).toBe(false);

  // The link works once
  const again = await anonymousPage(browser);
  await again.page.goto(url);
  await expect(again.page.getByRole('alert')).toContainText(/ungültig|abgelaufen/);
  await again.context.close();
  await child.context.close();
});
