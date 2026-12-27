import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addChild, addDays, createHousehold, createList, createTask, householdToday, type TaskRead } from './helpers';

interface BoardTask extends TaskRead {
  list_id: number;
  note: string | null;
  status: string;
  assign_mode: string;
  rotation: number[];
  rule: { freq: string; interval: number };
}

async function board(request: APIRequestContext, groupId: number): Promise<BoardTask[]> {
  return ((await (await request.get(`/api/v1/groups/${groupId}/board`)).json()) as { tasks: BoardTask[] }).tasks;
}

async function log(request: APIRequestContext, groupId: number) {
  const response = await request.get(`/api/v1/groups/${groupId}/distribution`);
  return ((await response.json()) as { completions: { task_title: string; kind: string; done_by: number | null }[] }).completions;
}

/** A part of a page by its label, which ends with how many it holds: "Heute 3". */
const section = (page: Page, name: string) => page.getByRole('region', { name: new RegExp(`^${name} \\d+$`) });
const sheet = (page: Page) => page.getByRole('dialog');

test('the line on Today adds a task for today and for oneself, or as chosen', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  await createList(request, group.id, 'Wohnung');
  const garden = await createList(request, group.id, 'Garten');

  await page.goto(`/g/${group.id}/today`);
  const line = page.getByLabel('Neue Aufgabe');
  // The choices only show once something is typed
  await expect(page.getByRole('group', { name: 'Wann' })).toBeHidden();
  await line.fill('Altglas wegbringen');
  await expect(page.getByRole('group', { name: 'Wann' }).getByRole('button', { name: 'Heute' })).toHaveAttribute('aria-pressed', 'true');
  await line.press('Enter');
  await expect(page.getByRole('status').getByText('„Altglas wegbringen“ ist dazugekommen.')).toBeVisible();
  await expect(line).toHaveValue('');
  await expect(section(page, 'Heute').getByRole('button', { name: /^Altglas wegbringen.*ich/ })).toBeVisible();

  await line.fill('Hecke schneiden');
  await page.getByRole('group', { name: 'Wann' }).getByRole('button', { name: 'Morgen' }).click();
  await page.getByRole('group', { name: 'Für wen' }).getByRole('button', { name: 'Wer Zeit hat' }).click();
  await page.getByRole('combobox', { name: 'Liste' }).selectOption({ label: 'Garten' });
  await page.getByRole('button', { name: 'Dazu' }).click();
  await expect(section(page, 'Bald').getByRole('button', { name: /^Hecke schneiden.*wer Zeit hat/ })).toBeVisible();

  const tasks = await board(request, group.id);
  expect(tasks.find((t) => t.title === 'Altglas wegbringen')).toMatchObject({ due_on: today, assignee_id: me });
  expect(tasks.find((t) => t.title === 'Hecke schneiden')).toMatchObject({ due_on: addDays(today, 1), assignee_id: null, list_id: garden.id });

  // The list chosen last is offered again; day and person start over
  await line.fill('Rasen mähen');
  await expect(page.getByRole('combobox', { name: 'Liste' })).toHaveValue(String(garden.id));
  await expect(page.getByRole('group', { name: 'Wann' }).getByRole('button', { name: 'Heute' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Für wen' }).getByRole('button', { name: 'Für mich' })).toHaveAttribute('aria-pressed', 'true');
});

test('a tap on a task opens its sheet: the note with its link, another day, skip', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const weekly = await createTask(request, group.id, {
    list_id: list.id, title: 'Bad putzen', rule: { freq: 'week' }, anchor_on: today, note: 'Mittel unter der Spüle, siehe https://example.org/putzplan.',
  });

  await page.goto(`/g/${group.id}/today`);
  await expect(section(page, 'Heute').getByRole('button', { name: /^Bad putzen.*mit Notiz/ })).toBeVisible();
  await page.getByRole('button', { name: /^Bad putzen.*jeden/ }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Bad putzen' })).toBeVisible();
  // The address is a link that opens beside the app; the full stop after it is not part of it
  const link = sheet(page).getByRole('link', { name: 'https://example.org/putzplan' });
  await expect(link).toHaveAttribute('href', 'https://example.org/putzplan');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  await sheet(page).getByRole('group', { name: 'Verschieben' }).getByRole('button', { name: 'Morgen' }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByRole('status').getByText(/^Verschoben auf/)).toBeVisible();
  await expect(section(page, 'Bald').getByRole('button', { name: /^Bad putzen.*jeden/ })).toBeVisible();
  expect((await board(request, group.id)).find((t) => t.id === weekly.id)!.due_on).toBe(addDays(today, 1));

  // Another day from the calendar
  await page.getByRole('button', { name: /^Bad putzen.*jeden/ }).click();
  await sheet(page).getByLabel('Verschieben auf').fill(addDays(today, 2));
  await sheet(page).getByRole('button', { name: 'Verschieben', exact: true }).click();
  await expect.poll(async () => (await board(request, group.id)).find((t) => t.id === weekly.id)!.due_on).toBe(addDays(today, 2));

  // Skip: the next date of the series (a week on, so no longer on Today), and nothing counts as done
  await page.getByRole('button', { name: /^Bad putzen.*jeden/ }).click();
  await sheet(page).getByRole('button', { name: 'Aussetzen' }).click();
  await expect(sheet(page)).toBeHidden();
  await expect.poll(async () => (await board(request, group.id)).find((t) => t.id === weekly.id)!.due_on).toBe(addDays(today, 7));
  expect((await log(request, group.id)).map((c) => c.kind)).toEqual(['skipped']);
  await expect(section(page, 'Bald')).toBeHidden();
  await expect(section(page, 'Heute erledigt').getByRole('listitem')).toContainText(/Bad putzen.*ausgesetzt/);

  // The task's own page is one tap further, from its list
  await page.goto(`/g/${group.id}/lists/${list.id}`);
  await section(page, 'Später').getByRole('button', { name: /^Bad putzen.*jeden/ }).click();
  await sheet(page).getByRole('link', { name: 'Bearbeiten' }).click();
  await expect(page).toHaveURL(new RegExp(`/g/${group.id}/tasks/${weekly.id}$`));
  await expect(page.getByLabel('Was', { exact: true })).toHaveValue('Bad putzen');
});

test('the sheet ticks off, also for someone else', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  await createTask(request, group.id, { list_id: list.id, title: 'Müll raus', due_on: today });
  await createTask(request, group.id, { list_id: list.id, title: 'Tisch decken', due_on: today });

  await page.goto(`/g/${group.id}/today`);
  await page.getByRole('button', { name: /^Müll raus einmalig/ }).click();
  await sheet(page).getByRole('button', { name: 'Erledigt', exact: true }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByRole('status').getByText('Erledigt')).toBeVisible();

  await page.getByRole('button', { name: /^Tisch decken einmalig/ }).click();
  await sheet(page).getByRole('button', { name: 'Für jemand anderen' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Für wen zählt es?' })).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Emma' }).click();
  await expect(page.getByRole('status').getByText('Erledigt für Emma')).toBeVisible();
  await expect.poll(async () => (await log(request, group.id)).length).toBe(2);
  const entries = await log(request, group.id);
  expect(entries.find((c) => c.task_title === 'Müll raus')!.done_by).toBe(me);
  expect(entries.find((c) => c.task_title === 'Tisch decken')!.done_by).toBe(emma);
});

test('done today: what was ticked off stays in sight and can be taken back', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const daily = await createTask(request, group.id, { list_id: list.id, title: 'Geschirrspüler', rule: { freq: 'day' }, anchor_on: today });
  await createTask(request, group.id, { list_id: list.id, title: 'Müll raus', due_on: today });
  const room = await createTask(request, group.id, { list_id: list.id, title: 'Zimmer', due_on: today, assign_mode: 'person', assignee_id: emma });

  await page.goto(`/g/${group.id}/today`);
  await expect(section(page, 'Heute').getByRole('listitem')).toHaveCount(3);
  await expect(section(page, 'Heute erledigt')).toBeHidden();
  await expect(page.getByText(/von \d+ erledigt/)).toBeHidden();

  await page.getByRole('button', { name: 'Geschirrspüler erledigt' }).click();
  await page.getByRole('button', { name: 'Müll raus erledigt' }).click();
  const done = section(page, 'Heute erledigt');
  await expect(done.getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('2 von 3 erledigt')).toBeVisible();
  // Ticked for a child: the entry says for whom, and who tapped
  await page.getByRole('button', { name: 'Zimmer für Emma erledigt' }).click();
  await expect(done.getByRole('listitem').filter({ hasText: 'Zimmer' })).toContainText(/Emma · abgehakt von/);
  await expect(page.getByText('Für heute ist alles erledigt.')).toBeVisible();
  await expect(page.getByText('Heute ist nichts fällig.')).toBeHidden();

  // After a reload it is all still there, from the server
  await expect.poll(async () => (await log(request, group.id)).length).toBe(3);
  await page.reload();
  await expect(done.getByRole('listitem')).toHaveCount(3);

  // Under "mine" only what counts for oneself
  await page.getByRole('group', { name: 'Zeigen' }).getByRole('button', { name: 'Meins' }).click();
  await expect(done.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('group', { name: 'Zeigen' }).getByRole('button', { name: 'Alle', exact: true }).click();

  await done.getByRole('button', { name: 'Geschirrspüler zurücknehmen' }).click();
  await expect(page.getByRole('status').getByText('Rückgängig gemacht')).toBeVisible();
  await expect(done.getByRole('listitem')).toHaveCount(2);
  await expect(section(page, 'Heute').getByRole('button', { name: /^Geschirrspüler täglich/ })).toBeVisible();
  await expect(page.getByText('2 von 3 erledigt')).toBeVisible();
  expect((await board(request, group.id)).find((t) => t.id === daily.id)!.due_on).toBe(today);
  expect((await log(request, group.id)).map((c) => c.task_title).sort()).toEqual(['Müll raus', 'Zimmer']);
  expect((await board(request, group.id)).find((t) => t.id === room.id)!.status).toBe('closed');
});

test('done today also shows ticks that still wait for a connection', async ({ page, request, context }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Keller');
  const task = await createTask(request, group.id, { list_id: list.id, title: 'Katzenklo', rule: { freq: 'day' }, anchor_on: today });
  await page.goto(`/g/${group.id}/today`);
  await expect(page.getByRole('button', { name: 'Katzenklo erledigt' })).toBeVisible();

  await context.setOffline(true);
  await page.getByRole('button', { name: 'Katzenklo erledigt' }).click();
  const done = section(page, 'Heute erledigt');
  await expect(done.getByRole('listitem')).toContainText('wartet auf Verbindung');
  // Taken back before it was ever sent: nothing reaches the server
  await done.getByRole('button', { name: 'Katzenklo zurücknehmen' }).click();
  await expect(done).toBeHidden();
  await expect(section(page, 'Heute').getByRole('button', { name: /^Katzenklo täglich/ })).toBeVisible();
  await context.setOffline(false);
  await page.reload();
  await expect(section(page, 'Heute').getByRole('button', { name: /^Katzenklo täglich/ })).toBeVisible();
  expect(await log(request, group.id)).toEqual([]);
  expect((await board(request, group.id)).find((t) => t.id === task.id)!.due_on).toBe(today);
});

test('a list shows its tasks in parts: due, later, some day, done', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const base = { list_id: list.id };
  await createTask(request, group.id, { ...base, title: 'Pflanzen gießen', due_on: addDays(today, -1) });
  await createTask(request, group.id, { ...base, title: 'Bad putzen', due_on: today });
  await createTask(request, group.id, { ...base, title: 'Fenster putzen', due_on: addDays(today, 30) });
  await createTask(request, group.id, { ...base, title: 'Gewürzregal ausmisten' });
  const closed = await createTask(request, group.id, { ...base, title: 'Lampe tauschen', due_on: today });
  expect((await request.post(`/api/v1/groups/${group.id}/tasks/${closed.id}/done`, { data: { version: closed.version } })).status()).toBe(200);

  await page.goto(`/g/${group.id}/lists/${list.id}`);
  await expect(section(page, 'Fällig').getByRole('listitem')).toHaveText([/Pflanzen gießen/, /Bad putzen/]);
  await expect(section(page, 'Später').getByRole('listitem')).toHaveText([/Fenster putzen/]);
  await expect(section(page, 'Irgendwann').getByRole('listitem')).toHaveText([/Gewürzregal ausmisten/]);
  await expect(section(page, 'Erledigt').getByRole('listitem')).toHaveText([/Lampe tauschen/]);
  // The sheet of a task that is done offers to open it again
  await section(page, 'Erledigt').getByRole('button', { name: /^Lampe tauschen einmalig/ }).click();
  await sheet(page).getByRole('button', { name: 'Wieder öffnen' }).click();
  await expect(section(page, 'Fällig').getByRole('listitem')).toHaveCount(3);
  await expect(section(page, 'Erledigt')).toBeHidden();
});

test('the search finds tasks in all lists, by title and note', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const today = await householdToday(request, group.id);
  const flat = await createList(request, group.id, 'Wohnung');
  const garden = await createList(request, group.id, 'Garten');
  const old = await createList(request, group.id, 'Altes');
  await createTask(request, group.id, { list_id: flat.id, title: 'Restmüll rausstellen', due_on: today, note: 'Tonne steht im Hof' });
  await createTask(request, group.id, { list_id: garden.id, title: 'Biomüll leeren', due_on: addDays(today, 40) });
  await createTask(request, group.id, { list_id: garden.id, title: 'Rasen mähen' });
  await createTask(request, group.id, { list_id: old.id, title: 'Sperrmüll anmelden' });
  const archived = await request.patch(`/api/v1/groups/${group.id}/lists/${old.id}`, { data: { version: 1, archived: true } });
  expect(archived.status()).toBe(200);

  await page.goto(`/g/${group.id}/lists`);
  const search = page.getByLabel('Aufgaben suchen');
  await search.fill('mull');
  const found = page.getByRole('region', { name: '2 Treffer' });
  // Overdue and due first; the list is named, and an archived list is left out
  await expect(found.getByRole('listitem')).toHaveText([/Restmüll rausstellen.*Wohnung/, /Biomüll leeren.*Garten/]);
  await expect(page.getByRole('link', { name: /Garten/ })).toBeHidden();
  await search.fill('hof');
  await expect(page.getByRole('region', { name: '1 Treffer' }).getByRole('listitem')).toHaveText([/Restmüll rausstellen/]);
  // Ticking off works from what was found
  await page.getByRole('button', { name: 'Restmüll rausstellen erledigt' }).click();
  await expect(page.getByRole('status').getByText('Erledigt')).toBeVisible();
  await search.fill('gibtsnicht');
  await expect(page.getByText('Nichts gefunden.')).toBeVisible();
  await search.fill('');
  await expect(page.getByRole('link', { name: /Garten/ })).toBeVisible();
});

test('a copy of a task starts with its rule, people and note', async ({ page, request }) => {
  const { group, me } = await createHousehold(request);
  const emma = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const list = await createList(request, group.id, 'Wohnung');
  const source = await createTask(request, group.id, {
    list_id: list.id, title: 'Bad putzen', rule: { freq: 'week', interval: 2 }, anchor_on: today, note: 'Mittel unter der Spüle',
    assign_mode: 'rotation', rotation: [me, emma],
  });

  await page.goto(`/g/${group.id}/lists/${list.id}`);
  await page.getByRole('button', { name: /^Bad putzen.*alle 2 Wochen/ }).click();
  await sheet(page).getByRole('link', { name: 'Kopieren' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Neue Aufgabe' })).toBeVisible();
  await expect(page.getByText('Übernommen aus „Bad putzen“.')).toBeVisible();
  await page.getByLabel('Was', { exact: true }).fill('Küche putzen');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('button', { name: /^Küche putzen.*alle 2 Wochen/ })).toBeVisible();

  const tasks = await board(request, group.id);
  expect(tasks).toHaveLength(2);
  const copy = tasks.find((t) => t.title === 'Küche putzen')!;
  expect(copy).toMatchObject({ note: 'Mittel unter der Spüle', assign_mode: 'rotation', rotation: [me, emma], rule: { freq: 'week', interval: 2 }, due_on: today });
  expect(copy.id).not.toBe(source.id);
});
