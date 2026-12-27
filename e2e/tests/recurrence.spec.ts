import { expect, test, type Page } from '@playwright/test';
import { createHousehold, createList, householdToday } from './helpers';

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
/** As the preview writes a day in German: "8.12." */
const dayMonth = (day: string) => `${utc(day).getUTCDate()}.${utc(day).getUTCMonth() + 1}.`;

/** The last day of the month of `day` and of the two months after it. */
function monthEnds(day: string): string[] {
  const start = utc(day);
  return [1, 2, 3].map((n) => iso(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 0))));
}

/** The second Tuesday of each month, the first three on or after `day`. */
function secondTuesdays(day: string): string[] {
  const found: string[] = [];
  const start = utc(day);
  for (let month = 0; found.length < 3; month += 1) {
    const first = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + month, 1));
    const offset = (2 - first.getUTCDay() + 7) % 7; // 2 = Tuesday
    const second = iso(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1 + offset + 7)));
    if (second >= day) found.push(second);
  }
  return found;
}

async function newTask(page: Page, groupId: number, listId: number, title: string) {
  await page.goto(`/g/${groupId}/tasks/new?list=${listId}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Neue Aufgabe' })).toBeVisible();
  await page.getByLabel('Was', { exact: true }).fill(title);
  await page.getByRole('group', { name: 'Wie oft' }).getByRole('button', { name: 'Monatlich' }).click();
}

const preview = (page: Page) => page.getByRole('list', { name: 'Nächste Termine' }).getByRole('listitem');

test('the sheet says the rule in words and shows the next dates: the last day of the month', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Geld');
  await newTask(page, group.id, list.id, 'Kontoauszug ablegen');
  await page.getByRole('group', { name: 'Welcher Tag' }).getByRole('button', { name: 'Tag im Monat', exact: true }).click();
  await page.getByRole('combobox', { name: /^Tag\b/ }).selectOption({ label: 'Letzter' });
  await expect(page.locator('.rule-says')).toContainText(/^Monatlich am Monatsletzten\. Bleibt im Takt/);
  const expected = monthEnds(today);
  await expect(preview(page)).toHaveCount(3);
  for (const [index, day] of expected.entries()) await expect(preview(page).nth(index)).toContainText(dayMonth(day));

  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('button', { name: /Kontoauszug ablegen.*monatlich am Monatsletzten/ })).toBeVisible();
  const board = await (await request.get(`/api/v1/groups/${group.id}/board`)).json();
  expect(board.tasks[0].due_on).toBe(expected[0]);
});

test('the second Tuesday of the month, the same in the preview and on the server', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Verein');
  await newTask(page, group.id, list.id, 'Vereinsabend');
  await page.getByRole('group', { name: 'Welcher Tag' }).getByRole('button', { name: 'Wochentag im Monat' }).click();
  await page.getByRole('combobox', { name: /^Welcher\b/ }).selectOption({ label: '2.' });
  await page.getByRole('combobox', { name: /^Wochentag\b/ }).selectOption({ label: 'Dienstag' });
  await expect(page.locator('.rule-says')).toContainText(/^Monatlich am 2\. Dienstag/);
  const expected = secondTuesdays(today);
  for (const [index, day] of expected.entries()) await expect(preview(page).nth(index)).toContainText(`Di ${dayMonth(day)}`);

  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('button', { name: /^Vereinsabend monatlich/ })).toBeVisible();
  const board = await (await request.get(`/api/v1/groups/${group.id}/board`)).json();
  expect(board.tasks[0].due_on).toBe(expected[0]);
});
