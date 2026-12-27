import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addChild, addDays, createHousehold, createList, createTask, householdToday } from './helpers';

interface BoardTask {
  id: number;
  title: string;
  list_id: number;
  due_on: string | null;
  assign_mode: string;
  rule: { freq: string; interval: number; base: string };
}

async function board(request: APIRequestContext, groupId: number) {
  return (await (await request.get(`/api/v1/groups/${groupId}/board`)).json()) as { lists: { id: number; name: string }[]; tasks: BoardTask[] };
}

/** A day of the week by the start of its label: "Heute · ", "Morgen · ", or the weekday in words. */
const day = (page: Page, start: RegExp) => page.getByRole('region', { name: start });
const weekdayOf = (iso: string) => new Intl.DateTimeFormat('de-AT', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

test('the week: each day with what is due, and the later dates of what repeats', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const base = { list_id: list.id };
  await createTask(request, group.id, { ...base, title: 'Tisch decken', rule: { freq: 'day' }, anchor_on: today, assign_mode: 'rotation', rotation: [me, emma] });
  await createTask(request, group.id, { ...base, title: 'Geschirrspüler', rule: { freq: 'day' }, anchor_on: today });
  await createTask(request, group.id, { ...base, title: 'Blumen gießen', rule: { freq: 'day', interval: 2 }, anchor_on: today });
  await createTask(request, group.id, { ...base, title: 'Hecke schneiden', due_on: addDays(today, 3) });
  await createTask(request, group.id, { ...base, title: 'Pflanzen umtopfen', due_on: addDays(today, -1) });
  await createTask(request, group.id, { ...base, title: 'Fenster putzen', due_on: addDays(today, 20) });

  await page.goto(`/g/${group.id}/today`);
  await page.getByRole('tab', { name: 'Woche' }).click();
  await expect(page).toHaveURL(/\?tab=week$/);
  // Seven days, and what is overdue before them
  await expect(page.getByRole('region', { name: /^Überfällig 1$/ }).getByRole('listitem')).toHaveText([/Pflanzen umtopfen/]);
  await expect(day(page, /^Heute · /).getByRole('listitem')).toHaveText([/Blumen gießen/, /Geschirrspüler/, /Tisch decken.*ich/]);
  // Tomorrow: the task in turns names the next person and cannot be ticked yet; what comes
  // every day without turns stands on its next day only
  const tomorrow = day(page, /^Morgen · /);
  await expect(tomorrow.getByRole('listitem')).toHaveText([/Tisch decken.*Emma ist dran/]);
  await expect(tomorrow.getByRole('button')).toHaveCount(0);
  const third = day(page, new RegExp(`^${weekdayOf(addDays(today, 2))}, `));
  await expect(third.getByRole('listitem')).toHaveText([/Blumen gießen/, /Tisch decken.*ich/]);
  await expect(day(page, new RegExp(`^${weekdayOf(addDays(today, 3))}, `)).getByRole('listitem')).toHaveText([/Hecke schneiden/, /Tisch decken.*Emma ist dran/]);
  await expect(page.getByText('Fenster putzen')).toBeHidden();
  await expect(page.getByText('Nichts fällig.')).toHaveCount(0);

  // Ticked off in the week: tomorrow's date is now the one that is due, for Emma
  await day(page, /^Heute · /).getByRole('button', { name: 'Tisch decken erledigt' }).click();
  await expect(tomorrow.getByRole('button', { name: 'Tisch decken für Emma erledigt' })).toBeVisible();
  await expect(day(page, /^Heute · /).getByRole('listitem')).toHaveCount(2);

  // "Mine" narrows every day; a reload stays in the week
  await page.getByRole('group', { name: 'Zeigen' }).getByRole('button', { name: 'Meins' }).click();
  await expect(day(page, /^Heute · /).getByText('Nichts fällig.')).toBeVisible();
  await expect(third.getByRole('listitem')).toHaveText([/Tisch decken.*ich/]);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Woche' })).toHaveAttribute('aria-selected', 'true');
  await expect(third.getByRole('listitem')).toHaveText([/Tisch decken.*ich/]);
  await page.getByRole('tab', { name: 'Heute' }).click();
  await expect(page.getByRole('region', { name: /^Heute erledigt 1$/ })).toBeVisible();
});

test('suggestions start a household: chosen chores become tasks that repeat, spread over the days', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);

  await page.goto(`/g/${group.id}/today`);
  await expect(page.getByRole('heading', { name: 'Womit soll es losgehen?' })).toBeVisible();
  await page.getByRole('button', { name: 'Vorschläge ansehen' }).click();
  const sheet = page.getByRole('dialog', { name: 'Vorschläge' });
  await expect(sheet.getByRole('button', { name: 'Aufgaben anlegen' })).toBeDisabled();
  await sheet.getByRole('group', { name: 'Küche' }).getByRole('button', { name: /^Geschirrspüler ausräumen/ }).click();
  await sheet.getByRole('group', { name: 'Bad' }).getByRole('button', { name: /^Bad putzen/ }).click();
  await sheet.getByRole('group', { name: 'Wohnen' }).getByRole('button', { name: /^Staubsaugen/ }).click();
  await sheet.getByRole('group', { name: 'Wohnen' }).getByRole('button', { name: /^Fenster putzen/ }).click();
  // A second tap takes one out again
  await sheet.getByRole('group', { name: 'Wohnen' }).getByRole('button', { name: /^Staub wischen/ }).click();
  await sheet.getByRole('group', { name: 'Wohnen' }).getByRole('button', { name: /^Staub wischen/ }).click();
  await sheet.getByRole('button', { name: '4 Aufgaben anlegen' }).click();
  await expect(page.getByRole('status').getByText('4 Aufgaben angelegt')).toBeVisible();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('region', { name: /^Heute 1$/ }).getByRole('listitem')).toHaveText([/Geschirrspüler ausräumen.*täglich/]);

  const now = await board(request, group.id);
  expect(now.lists.map((l) => l.name)).toEqual(['Wohnung']);
  const by = (title: string) => now.tasks.find((t) => t.title === title)!;
  expect(by('Geschirrspüler ausräumen')).toMatchObject({ due_on: today, rule: { freq: 'day', interval: 1 }, assign_mode: 'open' });
  // Weekly ones start on the days after, in the order they were chosen; rare ones in a week
  expect(by('Bad putzen')).toMatchObject({ due_on: addDays(today, 1), rule: { freq: 'week', interval: 1, base: 'fixed' } });
  expect(by('Staubsaugen')).toMatchObject({ due_on: addDays(today, 2), rule: { freq: 'week', interval: 1 } });
  expect(by('Fenster putzen')).toMatchObject({ due_on: addDays(today, 7), rule: { freq: 'month', interval: 3, base: 'floating' } });
  expect(now.tasks).toHaveLength(4);
});

test('an empty list offers the suggestions, and they go into that list', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  await createList(request, group.id, 'Wohnung');
  const cellar = await createList(request, group.id, 'Keller');

  await page.goto(`/g/${group.id}/lists/${cellar.id}`);
  await expect(page.getByText('Diese Liste ist leer.')).toBeVisible();
  await page.getByRole('button', { name: 'Vorschläge ansehen' }).click();
  const sheet = page.getByRole('dialog', { name: 'Vorschläge' });
  await sheet.getByRole('button', { name: /^Wäsche waschen/ }).click();
  await sheet.getByRole('button', { name: '1 Aufgabe anlegen' }).click();
  await expect(page.getByRole('status').getByText('1 Aufgabe angelegt')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Wäsche waschen.*jeden/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Vorschläge ansehen' })).toBeHidden();
  const now = await board(request, group.id);
  expect(now.tasks.map((t) => [t.title, t.list_id])).toEqual([['Wäsche waschen', cellar.id]]);
});
