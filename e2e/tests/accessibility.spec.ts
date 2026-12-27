import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import {
  addChild, anonymousPage, axeViolations, closeSheet, createHousehold, createList, createTask, householdToday, joinByInvite, MAIL_DIR,
  openSetting, sheet, type Group,
} from './helpers';

// design.spec.ts scans every page of a household as it loads; this covers what appears after a
// click (also on the task pages), every sheet of the settings, the administration, the pages without an account, the
// English interface and the change of page.

async function heading(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

/** The sheets of the profile; those for mail and the provider only where the instance has them. */
const PROFILE_SHEETS = [
  'name', 'language', 'appearance', 'household', 'notifications', 'calendar', 'keys', ...(MAIL_DIR ? ['email'] : []),
  ...(process.env.E2E_OIDC === '1' ? ['signin'] : []), 'password', 'devices', 'log', 'data', 'delete',
];

/** A household with somebody of each kind and an absence, and the addresses of all its sheets. */
async function householdWithSheets(browser: Browser, request: APIRequestContext) {
  const { group } = await createHousehold(request);
  const other = await joinByInvite(browser, request, group.id, 'Mika');
  await other.context.close();
  const child = await addChild(request, group.id, 'Emma');
  const today = await householdToday(request, group.id);
  const added = await request.post(`/api/v1/groups/${group.id}/absences`, { data: { user_id: child, from_on: today, to_on: today } });
  expect(added.status(), await added.text()).toBe(201);
  const absence = ((await added.json()) as { id: number }).id;
  const { members } = (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as Group;
  const sheets = [
    ...members.map((m) => `member-${m.user_id}`), `member-${child}-link`, `member-${child}-name`, 'invite', 'person', 'away',
    `away-${absence}`, 'name', 'timezone', 'dayend', 'data', 'log', 'delete',
  ];
  const mika = members.find((m) => m.display_name === 'Mika')!.user_id;
  return { child, mika, page: `/g/${group.id}/household`, paths: sheets.map((name) => `/g/${group.id}/household?open=${name}`) };
}

async function openedSheet(page: Page, path: string) {
  await page.goto(path);
  await expect(sheet(page)).toBeVisible();
  await page.waitForLoadState('networkidle');
}

for (const scheme of ['light', 'dark'] as const) {
  test(`administration, forms and dialogs without violations in the ${scheme} scheme`, async ({ browser, page, request }) => {
    // Some twenty scans
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const found: string[] = [];
    const { group } = await createHousehold(request);

    // The administration and its sheets: a person with a new link, that invitation, a new one, the log
    const other = await joinByInvite(browser, request, group.id, 'Mika');
    await other.context.close();
    await page.goto('/admin');
    await heading(page);
    found.push(...(await axeViolations(page, '/admin')));
    const person = await openSetting(page, new RegExp(`@${other.username} `));
    await person.getByRole('button', { name: 'Link zum Zurücksetzen' }).click();
    await expect(person.getByLabel('Link', { exact: true })).toBeVisible();
    found.push(...(await axeViolations(page, '/admin person')));
    await closeSheet(page);
    await openSetting(page, `Neues Passwort für @${other.username}`);
    found.push(...(await axeViolations(page, '/admin invitation')));
    for (const name of ['invite', 'log']) {
      await openedSheet(page, `/admin?open=${name}`);
      found.push(...(await axeViolations(page, `/admin ${name}`)));
    }

    // Every setting of the profile, then the confirmation dialog before logging out
    for (const name of PROFILE_SHEETS) {
      await openedSheet(page, `/profile?open=${name}`);
      if (name === 'keys') await sheet(page).getByRole('button', { name: 'Neuen Schlüssel erstellen' }).click();
      if (name === 'log') await expect(sheet(page).getByText('Letzte Sicherheitsereignisse')).toBeVisible();
      found.push(...(await axeViolations(page, `/profile ${name}`)));
    }
    await page.goto('/profile');
    await heading(page);
    found.push(...(await axeViolations(page, '/profile')));
    await page.getByRole('button', { name: 'Abmelden', exact: true }).click();
    const dialog = page.locator('dialog.dialog');
    await expect(dialog).toBeVisible();
    found.push(...(await axeViolations(page, 'confirmation dialog')));
    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeHidden();
    expect(found).toEqual([]);
  });

  test(`every sheet of the household without violations in the ${scheme} scheme`, async ({ browser, page, request }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const found: string[] = [];
    const { child, paths } = await householdWithSheets(browser, request);
    for (const path of paths) {
      await openedSheet(page, path);
      // With the link made as well
      if (path.endsWith('open=invite') || path.endsWith(`open=member-${child}-link`)) {
        await sheet(page).getByRole('button', { name: 'Einladungslink erstellen' }).click();
        await expect(sheet(page).locator('input[readonly]')).toBeVisible();
      }
      found.push(...(await axeViolations(page, path)));
    }
    expect(found).toEqual([]);
  });

  test(`what a click opens on the task pages without violations in the ${scheme} scheme`, async ({ page, request }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const found: string[] = [];
    const { group } = await createHousehold(request);
    const emma = await addChild(request, group.id, 'Emma');
    const today = await householdToday(request, group.id);
    const list = await createList(request, group.id, 'Kinder');
    const child = { list_id: list.id, due_on: today, assign_mode: 'person', assignee_id: emma };
    await createTask(request, group.id, { ...child, title: 'Zimmer aufräumen' });
    await createTask(request, group.id, { ...child, title: 'Hausübung' });

    // The message after a tick, with its buttons
    await page.goto(`/g/${group.id}/lists/${list.id}`);
    await heading(page);
    const toast = page.getByRole('status').filter({ has: page.getByRole('button') });
    await page.getByRole('button', { name: 'Zimmer aufräumen für Emma erledigt' }).click();
    await expect(toast).toContainText('Erledigt für Emma');
    found.push(...(await axeViolations(page, 'message after a tick')));

    // The sheet that asks who it counts for; the message goes away by itself, so a second tick opens it
    await page.getByRole('button', { name: 'Hausübung für Emma erledigt' }).click();
    await toast.getByRole('button', { name: 'Ändern' }).click();
    const credit = page.getByRole('dialog', { name: 'Für wen zählt es?' });
    await expect(credit).toBeVisible();
    found.push(...(await axeViolations(page, 'who it counts for')));
    await page.keyboard.press('Escape');
    await expect(credit).toBeHidden();

    // The sheet of a list
    await page.getByRole('button', { name: 'Liste bearbeiten' }).click();
    const edit = page.getByRole('dialog', { name: 'Liste bearbeiten' });
    await expect(edit).toBeVisible();
    found.push(...(await axeViolations(page, 'the sheet of a list')));
    await page.keyboard.press('Escape');
    await expect(edit).toBeHidden();

    // Today with what was done, the line for a new task with its choices, and the sheet of a task
    await createTask(request, group.id, {
      list_id: list.id, title: 'Bad putzen', rule: { freq: 'week' }, anchor_on: today, note: 'Mittel unter der Spüle: https://example.org/putzplan',
    });
    await page.goto(`/g/${group.id}/today`);
    await heading(page);
    await expect(page.getByRole('region', { name: /^Heute erledigt/ }).getByRole('listitem')).toHaveCount(2);
    await page.getByLabel('Neue Aufgabe').fill('Altglas wegbringen');
    await expect(page.getByRole('group', { name: 'Wann' })).toBeVisible();
    found.push(...(await axeViolations(page, 'today with what was done and the choices of the line')));
    await page.getByLabel('Neue Aufgabe').fill('');
    await page.getByRole('button', { name: /^Bad putzen.*jeden/ }).click();
    const taskSheet = page.getByRole('dialog', { name: 'Bad putzen' });
    await expect(taskSheet.getByRole('link', { name: 'https://example.org/putzplan' })).toBeVisible();
    found.push(...(await axeViolations(page, 'the sheet of a task')));
    await page.keyboard.press('Escape');
    await expect(taskSheet).toBeHidden();

    // The week, with a day that has nothing and the later dates of what repeats
    await page.getByRole('tab', { name: 'Woche' }).click();
    await expect(page.getByRole('region', { name: /^Morgen · / })).toBeVisible();
    found.push(...(await axeViolations(page, 'the week')));

    // The suggestions in an empty list, one chosen
    const empty = await createList(request, group.id, 'Keller');
    await page.goto(`/g/${group.id}/lists/${empty.id}`);
    await heading(page);
    await page.getByRole('button', { name: 'Vorschläge ansehen' }).click();
    const suggestions = page.getByRole('dialog', { name: 'Vorschläge' });
    await suggestions.getByRole('button', { name: /^Bad putzen/ }).click();
    found.push(...(await axeViolations(page, 'the suggestions')));
    await page.keyboard.press('Escape');
    await expect(suggestions).toBeHidden();

    // What the search over all lists found
    await page.goto(`/g/${group.id}/lists`);
    await heading(page);
    await page.getByLabel('Aufgaben suchen').fill('putzen');
    await expect(page.getByRole('region', { name: '1 Treffer' })).toBeVisible();
    found.push(...(await axeViolations(page, 'what the search found')));

    // A new task with every part of its form open: a weekday of the month, in turns
    await page.goto(`/g/${group.id}/tasks/new?list=${list.id}`);
    await heading(page);
    await page.getByRole('group', { name: 'Wie oft' }).getByRole('button', { name: 'Monatlich' }).click();
    await page.getByRole('group', { name: 'Welcher Tag' }).getByRole('button', { name: 'Wochentag im Monat' }).click();
    await page.getByRole('group', { name: 'Wer es macht' }).getByRole('button', { name: 'Reihum' }).click();
    await expect(page.getByRole('list', { name: 'Reihenfolge' }).getByRole('listitem')).toHaveCount(2);
    await expect(page.getByRole('list', { name: 'Nächste Termine' }).getByRole('listitem')).toHaveCount(3);
    found.push(...(await axeViolations(page, 'a new task, monthly and in turns')));
    expect(found).toEqual([]);
  });

  test(`pages without an account without violations in the ${scheme} scheme`, async ({ browser }) => {
    const { context, page } = await anonymousPage(browser);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const found: string[] = [];
    for (const path of ['/register', '/forgot-password', '/invite']) {
      await page.goto(path);
      await heading(page);
      found.push(...(await axeViolations(page, path)));
    }
    await context.close();
    expect(found).toEqual([]);
  });
}

test('the settings, the administration and the pages without an account fit 320 px', async ({ page, browser, request }) => {
  // Every sheet once
  test.setTimeout(150_000);
  const household = await householdWithSheets(browser, request);
  const invited = await request.post('/api/v1/admin/invitations', { data: { role: 'user', note: 'Nachbarin aus dem dritten Stock' } });
  expect(invited.status(), await invited.text()).toBe(201);
  const invitation = ((await invited.json()) as { id: number }).id;
  await page.setViewportSize({ width: 320, height: 640 });
  const overflow = (target: Page) =>
    target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  // The sheet scrolls by itself: its own width counts too
  const sheetOverflow = () => sheet(page).locator('.panel').evaluate((panel) => panel.scrollWidth - panel.clientWidth);
  for (const path of ['/admin', '/profile', household.page]) {
    await page.goto(path);
    await heading(page);
    expect(await overflow(page), path).toBeLessThanOrEqual(0);
  }
  const admin = [`person-${household.mika}`, `invitation-${invitation}`, 'invite', 'log'].map((name) => `/admin?open=${name}`);
  for (const path of [...admin, ...PROFILE_SHEETS.map((name) => `/profile?open=${name}`), ...household.paths]) {
    await openedSheet(page, path);
    expect(await sheetOverflow(), path).toBeLessThanOrEqual(0);
  }

  const { context, page: anonymous } = await anonymousPage(browser);
  await anonymous.setViewportSize({ width: 320, height: 640 });
  for (const path of ['/register', '/forgot-password', '/invite']) {
    await anonymous.goto(path);
    await heading(anonymous);
    expect(await overflow(anonymous), path).toBeLessThanOrEqual(0);
  }
  await context.close();
});

test('the English interface without violations', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  expect((await request.patch('/api/v1/auth/me', { data: { locale: 'en' } })).status()).toBe(200);
  try {
    const found: string[] = [];
    const g = `/g/${group.id}`;
    // A new task twice: before there is a list it only says so, with one it is the form
    const paths = [`${g}/today`, `${g}/lists`, `${g}/tasks/new`, `${g}/distribution`, `${g}/household`, '/profile', '/admin'];
    for (const path of paths) {
      await page.goto(path);
      await heading(page);
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      found.push(...(await axeViolations(page, `en ${path}`)));
    }
    await createList(request, group.id, 'Flat');
    await page.goto(`${g}/tasks/new`);
    await expect(page.getByRole('heading', { level: 1, name: 'New task' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    found.push(...(await axeViolations(page, 'en the form of a new task')));
    expect(found).toEqual([]);
  } finally {
    await request.patch('/api/v1/auth/me', { data: { locale: null } });
  }
});

test('after a change of page the focus is at the content and the page is announced', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  await page.goto(`/g/${group.id}/today`);
  await heading(page);
  // Not on the first load: the browser announces the page itself
  await expect(page.locator('#page-announcer')).toHaveText('');

  await page.getByRole('navigation', { name: 'Bereiche' }).getByRole('link', { name: 'Listen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Listen' })).toBeVisible();
  await expect(page.locator('main#content')).toBeFocused();
  await expect(page.locator('#page-announcer')).toHaveText('Listen');

  // A page loaded on first use (its own chunk) is announced too
  await page.goto('/profile');
  await heading(page);
  await page.getByRole('link', { name: 'Verwaltung der Instanz' }).click();
  await expect(page.locator('#page-announcer')).toHaveText('Verwaltung der Instanz');
  await expect(page.locator('main#content')).toBeFocused();
  // The next Tab goes to the first control of the page (there once the people are loaded), not back to the navigation
  await expect(page.getByRole('button', { name: 'Einladen' })).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.getElementById('content')?.contains(document.activeElement))).toBe(true);
});
