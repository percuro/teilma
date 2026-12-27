import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addChild, addDays, axeViolations, createHousehold, createList, createTask, householdToday, openSetting } from './helpers';

interface BoardTask {
  id: number;
  title: string;
  status: string;
  due_on: string | null;
  stored_due_on: string | null;
  resume_on: string | null;
  assignee_id: number | null;
  version: number;
}
interface Board {
  tasks: BoardTask[];
  absences: { id: number; user_id: number | null; from_on: string; to_on: string }[];
}

const board = async (request: APIRequestContext, groupId: number) => (await (await request.get(`/api/v1/groups/${groupId}/board`)).json()) as Board;
const taskOf = async (request: APIRequestContext, groupId: number, title: string) => (await board(request, groupId)).tasks.find((t) => t.title === title)!;

/** A part of a page by its label, which ends with how many it holds: "Heute 3". */
const section = (page: Page, name: string) => page.getByRole('region', { name: new RegExp(`^${name} \\d+$`) });
const sheet = (page: Page) => page.getByRole('dialog');
const toast = (page: Page, text: string | RegExp) => page.getByRole('status').getByText(text);
const away = (page: Page) => page.getByRole('region', { name: 'Abwesenheit' });
const weekdayOf = (iso: string) => new Intl.DateTimeFormat('de-AT', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

async function enterAbsence(page: Page, groupId: number, who: string, lastDay: string) {
  await page.goto(`/g/${groupId}/household`);
  const form = await openSetting(page, /^Abwesenheit eintragen/);
  await form.getByRole('combobox', { name: /^Wer/ }).selectOption({ label: who });
  await form.getByLabel('Letzter Tag').fill(lastDay);
  await form.getByRole('button', { name: 'Eintragen' }).click();
  await expect(toast(page, 'Abwesenheit eingetragen')).toBeVisible();
}

test('a task is paused for a while: not due, in its own part, and goes on when the pause is ended', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Garten');
  await createTask(request, group.id, { list_id: list.id, title: 'Rasen mähen', rule: { freq: 'week' }, anchor_on: today, assign_mode: 'person', assignee_id: me });
  await createTask(request, group.id, { list_id: list.id, title: 'Hecke schneiden', due_on: today });

  await page.goto(`/g/${group.id}/today`);
  await expect(section(page, 'Heute').getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: /^Rasen mähen.*jeden/ }).click();
  await sheet(page).getByRole('group', { name: 'Pausieren' }).getByRole('button', { name: '1 Woche' }).click();
  await expect(toast(page, /^Pausiert, weiter am /)).toBeVisible();
  await expect(sheet(page)).toBeHidden();

  // Not due any more, and nothing in the task itself has moved
  await expect(section(page, 'Heute').getByRole('listitem')).toHaveText([/Hecke schneiden/]);
  const paused = await taskOf(request, group.id, 'Rasen mähen');
  expect(paused).toMatchObject({ status: 'paused', stored_due_on: today, resume_on: addDays(today, 7), due_on: addDays(today, 7) });
  await page.getByRole('button', { name: '1 pausierte Aufgabe zeigen' }).click();
  await expect(page.getByRole('region', { name: 'Pausiert 1' }).getByRole('listitem')).toHaveText([/Rasen mähen.*pausiert, weiter am/]);

  // The list shows it in its own part; from there the pause is ended
  await page.goto(`/g/${group.id}/lists/${list.id}`);
  await expect(section(page, 'Fällig').getByRole('listitem')).toHaveText([/Hecke schneiden/]);
  await section(page, 'Pausiert').getByRole('button', { name: /^Rasen mähen.*pausiert/ }).click();
  await expect(sheet(page).getByText(/^Pausiert, weiter am /)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Jetzt fortsetzen' }).click();
  await expect(toast(page, 'Pause beendet')).toBeVisible();
  await expect(section(page, 'Pausiert')).toBeHidden();
  await expect(section(page, 'Fällig').getByRole('listitem')).toHaveCount(2);
  expect(await taskOf(request, group.id, 'Rasen mähen')).toMatchObject({ status: 'today', due_on: today, resume_on: null });

  // Until a day of one's choice
  await section(page, 'Fällig').getByRole('button', { name: /^Rasen mähen.*jeden/ }).click();
  await sheet(page).getByRole('button', { name: 'Bis zu einem Tag …' }).click();
  await sheet(page).getByLabel('Weiter am').fill(addDays(today, 30));
  await sheet(page).getByRole('button', { name: 'Pausieren', exact: true }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(section(page, 'Pausiert').getByRole('listitem')).toHaveCount(1);
  expect((await taskOf(request, group.id, 'Rasen mähen')).resume_on).toBe(addDays(today, 30));
});

test('someone is away: their tasks rest, turns pass them over, also for a tick without a connection', async ({ page, request, context }) => {
  const { group, me } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  await createTask(request, group.id, { list_id: list.id, title: 'Tisch decken', rule: { freq: 'day' }, anchor_on: today, assign_mode: 'rotation', rotation: [emma, me] });
  await createTask(request, group.id, { list_id: list.id, title: 'Zimmer aufräumen', rule: { freq: 'day' }, anchor_on: today, assign_mode: 'person', assignee_id: emma });

  await page.goto(`/g/${group.id}/today`);
  await page.getByRole('group', { name: 'Zeigen' }).getByRole('button', { name: 'Alle', exact: true }).click();
  await expect(section(page, 'Heute').getByRole('listitem')).toHaveText([/Tisch decken.*Emma ist dran/, /Zimmer aufräumen/]);

  // Emma is away today and the two days after
  await enterAbsence(page, group.id, 'Emma', addDays(today, 2));
  await expect(away(page).getByRole('listitem')).toHaveText([/Emma.*gerade weg/, /Abwesenheit eintragen/]);

  await page.goto(`/g/${group.id}/today`);
  // Her turn is mine for now, her own task rests
  await expect(section(page, 'Heute').getByRole('listitem')).toHaveText([/Tisch decken.*ich/]);
  await page.getByRole('button', { name: '1 pausierte Aufgabe zeigen' }).click();
  await expect(page.getByRole('region', { name: 'Pausiert 1' }).getByRole('listitem')).toHaveText([/Zimmer aufräumen.*weg, weiter am/]);

  // The week: mine tomorrow as well, Emma's again on the day she is back
  await page.getByRole('tab', { name: 'Woche' }).click();
  await expect(page.getByRole('region', { name: /^Morgen · / }).getByRole('listitem')).toHaveText([/Tisch decken.*ich/]);
  const back = page.getByRole('region', { name: new RegExp(`^${weekdayOf(addDays(today, 3))}, `) });
  await expect(back.getByRole('listitem').filter({ hasText: 'Tisch decken' })).toHaveText(/Emma ist dran/);
  await expect(back.getByRole('listitem').filter({ hasText: 'Zimmer aufräumen' })).toBeVisible();
  await page.getByRole('tab', { name: 'Heute' }).click();

  // Without a connection the device works out the same: tomorrow it is still my turn
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Tisch decken erledigt' }).click();
  await expect(page.getByText('1 Haken wartet auf Verbindung.')).toBeVisible();
  await expect(section(page, 'Bald').getByRole('listitem')).toHaveText([/Tisch decken.*ich/]);
  await context.setOffline(false);
  await expect(page.getByText(/Haken warte[nt] auf Verbindung/)).toBeHidden({ timeout: 30_000 });
  expect(await taskOf(request, group.id, 'Tisch decken')).toMatchObject({ due_on: addDays(today, 1), assignee_id: me });
  await page.reload();
  await expect(section(page, 'Bald').getByRole('listitem')).toHaveText([/Tisch decken.*ich/]);

  // Back today: everything stands as it would without the absence
  await page.goto(`/g/${group.id}/household`);
  const emmaAway = await openSetting(page, /^Emma.*gerade weg/);
  await emmaAway.getByRole('button', { name: /^Heute zurück/ }).click();
  await expect(toast(page, 'Abwesenheit beendet')).toBeVisible();
  await expect(away(page).getByText('Zurzeit ist niemand eingetragen')).toBeVisible();
  expect((await board(request, group.id)).absences).toEqual([]);
  expect(await taskOf(request, group.id, 'Zimmer aufräumen')).toMatchObject({ status: 'today', due_on: today });
  expect((await taskOf(request, group.id, 'Tisch decken')).assignee_id).toBe(emma);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`the household away: nothing falls due, and deleting the absence brings everything back (${scheme}, without violations)`, async ({ page, request }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const found: string[] = [];
    const { group } = await createHousehold(request);
    const today = await householdToday(request, group.id);
    const list = await createList(request, group.id, 'Wohnung');
    await createTask(request, group.id, { list_id: list.id, title: 'Bad putzen', rule: { freq: 'week' }, anchor_on: today });
    await createTask(request, group.id, { list_id: list.id, title: 'Fenster putzen', due_on: addDays(today, -3) });
    const before = await board(request, group.id);

    await enterAbsence(page, group.id, 'Alle (der ganze Haushalt)', addDays(today, 1));
    await expect(away(page).getByRole('listitem')).toHaveText([/Alle.*gerade weg/, /Abwesenheit eintragen/]);
    found.push(...(await axeViolations(page, 'the household with an absence')));

    await page.goto(`/g/${group.id}/today`);
    await expect(page.getByText(/Alle sind weg\. Weiter geht es am /)).toBeVisible();
    await expect(section(page, 'Überfällig')).toBeHidden();
    await expect(section(page, 'Heute')).toBeHidden();
    await page.getByRole('button', { name: '2 pausierte Aufgaben zeigen' }).click();
    await expect(page.getByRole('region', { name: 'Pausiert 2' }).getByRole('listitem')).toHaveText([/Fenster putzen.*alle weg, weiter am/, /Bad putzen.*alle weg, weiter am/]);
    found.push(...(await axeViolations(page, 'today while everyone is away')));

    // The sheet of a resting task says why, with the choices to pause it by itself
    await page.getByRole('button', { name: /^Bad putzen.*alle weg/ }).click();
    await expect(sheet(page).getByText(/Der Haushalt ist weg; weiter am /)).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Bis zu einem Tag …' }).click();
    await expect(sheet(page).getByLabel('Weiter am')).toBeVisible();
    found.push(...(await axeViolations(page, 'the sheet of a resting task')));
    await sheet(page).getByRole('link', { name: 'Abwesenheiten ansehen' }).click();

    await expect(page).toHaveURL(/\/household#away$/);
    const everyone = await openSetting(page, /^Alle.*gerade weg/);
    await everyone.getByRole('button', { name: /^Löschen/ }).click();
    await expect(toast(page, 'Abwesenheit gelöscht')).toBeVisible();
    expect(await board(request, group.id)).toEqual(before);
    await page.goto(`/g/${group.id}/today`);
    await expect(section(page, 'Überfällig').getByRole('listitem')).toHaveText([/Fenster putzen/]);
    await expect(section(page, 'Heute').getByRole('listitem')).toHaveText([/Bad putzen/]);
    expect(found).toEqual([]);
  });
}
