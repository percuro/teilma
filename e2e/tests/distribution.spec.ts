import { expect, test } from '@playwright/test';
import { addChild, axeViolations, createHousehold, createList, createTask, householdToday } from './helpers';

test('who did what: in the order of the household, by list and period, one person at a time', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const myName = group.members[0].display_name;
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const flat = await createList(request, group.id, 'Wohnung');
  const garden = await createList(request, group.id, 'Garten');
  const tick = async (listId: number, title: string, doneBy: number) => {
    const task = await createTask(request, group.id, { list_id: listId, title, due_on: today });
    const done = await request.post(`/api/v1/groups/${group.id}/tasks/${task.id}/done`, { data: { version: task.version, done_by: doneBy } });
    expect(done.status(), await done.text()).toBe(200);
  };
  await tick(flat.id, 'Staubsaugen', me);
  await tick(flat.id, 'Fenster putzen', me);
  await tick(garden.id, 'Laub rechen', emma);

  await page.goto(`/g/${group.id}/distribution`);
  await expect(page.getByText('Zum Überblick, nicht zum Vergleichen.')).toBeVisible();
  const bars = page.locator('.shares > li');
  // The order of the household, not the most done first
  await expect(bars).toHaveCount(2);
  await expect(bars.nth(0)).toContainText(`${myName}2`);
  await expect(bars.nth(1)).toContainText('Emma1');
  const history = page.locator('ul.list.card');
  await expect(history.getByRole('listitem')).toHaveCount(3);

  await page.getByRole('combobox', { name: /^Liste/ }).selectOption({ label: 'Garten' });
  await expect(bars.nth(0)).toContainText(`${myName}0`);
  await expect(bars.nth(1)).toContainText('Emma1');
  await page.getByRole('combobox', { name: /^Liste/ }).selectOption({ label: 'Alle Listen' });

  // A tap on a person: only their entries below, the bars stay
  await page.getByRole('button', { name: /^Emma\s*1\s*erledigt$/ }).click();
  await expect(page.getByRole('button', { name: /^Emma/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Zuletzt · Emma' })).toBeVisible();
  await expect(history.getByRole('listitem')).toHaveCount(1);
  await expect(history).toContainText('Laub rechen');
  await expect(bars).toHaveCount(2);
  expect(await axeViolations(page, 'distribution for one person')).toEqual([]);

  await page.getByRole('group', { name: 'Zeitraum' }).getByRole('button', { name: '3 Monate' }).click();
  await expect(page.getByRole('heading', { name: 'Zuletzt · Emma' })).toBeVisible();
  await page.getByRole('button', { name: 'Alle zeigen' }).click();
  await expect(page.getByRole('heading', { name: 'Zuletzt', exact: true })).toBeVisible();
  await expect(history.getByRole('listitem')).toHaveCount(3);
});
