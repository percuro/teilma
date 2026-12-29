import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import {
  addExpense, addPerson, anonymousPage, axeViolations, closeSheet, confirmDialog, createGroup, joinByInvite, MAIL_DIR, openDivision,
  openMore, openSetting, sheet, unfold, type Group,
} from './helpers';

// design.spec.ts scans every page of a group as it loads; this covers what appears after a
// click (also on the pages of the expenses), every sheet of the settings, the administration, the pages without an
// account, the English interface and the change of page.

async function heading(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

/** The sheets of the profile; those for mail and the provider only where the instance has them. */
const PROFILE_SHEETS = [
  'name', 'language', 'appearance', 'payout', 'group', 'notifications', 'keys', ...(MAIL_DIR ? ['email'] : []),
  ...(process.env.E2E_OIDC === '1' ? ['signin'] : []), 'password', 'devices', 'log', 'data', 'delete',
];

/** A group with somebody of each kind, and the addresses of all its sheets. */
async function groupWithSheets(browser: Browser, request: APIRequestContext) {
  const { group } = await createGroup(request);
  const other = await joinByInvite(browser, request, group.id, 'Mika');
  await other.context.close();
  const child = await addPerson(request, group.id, 'Emma');
  const { members } = (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as Group;
  const sheets = [
    ...members.map((m) => `member-${m.user_id}`), `member-${child}-link`, `member-${child}-name`, 'invite', 'person', 'name', 'timezone',
    'usual', 'currency', 'simplify', 'data', 'leave', 'delete',
  ];
  const mika = members.find((m) => m.display_name === 'Mika')!.user_id;
  return { child, mika, page: `/g/${group.id}/settings`, paths: sheets.map((name) => `/g/${group.id}/settings?open=${name}`) };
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
    const { group } = await createGroup(request);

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

  test(`every sheet of the group without violations in the ${scheme} scheme`, async ({ browser, page, request }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const found: string[] = [];
    const { child, paths } = await groupWithSheets(browser, request);
    for (const path of paths) {
      await openedSheet(page, path);
      // With the link made as well
      if (path.endsWith('open=invite') || path.endsWith(`open=member-${child}-link`)) {
        if (path.endsWith('open=invite')) {
          await sheet(page).getByRole('button', { name: 'Link für die Gruppe erstellen' }).click();
          await expect(sheet(page).getByText(/^Gilt bis /)).toBeVisible();
          await unfold(sheet(page), 'Link für eine Person');
        }
        await sheet(page).getByRole('button', { name: 'Einladungslink erstellen' }).click();
        await expect(sheet(page).getByLabel(/^(Einladungslink|Link zum Übernehmen)$/)).toBeVisible();
      }
      if (path.endsWith('open=usual')) {
        found.push(...(await axeViolations(page, `${path}, equal`)));
        await sheet(page).getByRole('button', { name: 'Prozent' }).click();
        await sheet(page).getByLabel('Prozent für Mika').fill('40');
        await expect(sheet(page).getByText('Noch 60 % offen')).toBeVisible();
      }
      found.push(...(await axeViolations(page, path)));
    }
    expect(found).toEqual([]);
  });

  test(`what a click opens on the pages of the expenses without violations in the ${scheme} scheme`, async ({ page, request }) => {
    // Some twenty scans
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const found: string[] = [];
    const scan = async (label: string) => {
      await page.waitForLoadState('networkidle');
      found.push(...(await axeViolations(page, label)));
    };
    const { group, me } = await createGroup(request);
    const jonas = await addPerson(request, group.id, 'Jonas');
    const lea = await addPerson(request, group.id, 'Léa');
    // Paid back to exactly whoever paid: then there is one payment to make and one to get
    expect((await request.patch(`/api/v1/groups/${group.id}`, { data: { simplify: false } })).status()).toBe(200);
    await addExpense(request, group.id, me, [me, jonas], { title: 'Einkauf', amount_cents: 4000 });
    await addExpense(request, group.id, lea, [me, lea], { title: 'Museum', amount_cents: 1800 });
    const g = `/g/${group.id}`;

    await page.goto(`${g}?open=filter`);
    await expect(sheet(page)).toBeVisible();
    await scan('the filter of the list');
    await closeSheet(page);
    await page.getByRole('searchbox', { name: 'Suchen' }).fill('Zahnbürste');
    await expect(page.getByText('Nichts gefunden')).toBeVisible();
    await scan('a search that finds nothing');

    await page.goto(`${g}/new`);
    await heading(page);
    await page.getByLabel('Betrag', { exact: true }).fill('60');
    await scan('a new expense');
    await openMore(page);
    await openDivision(page);
    const split = page.getByRole('group', { name: 'Wie wird geteilt?' });
    for (const method of ['Gleich', 'Beträge', 'Prozent', 'Anteile']) {
      await split.getByRole('button', { name: method, exact: true }).click();
      await expect(split.getByRole('button', { name: method, exact: true })).toHaveAttribute('aria-pressed', 'true');
      // Something typed for one, so that what is still open is said as well
      if (method === 'Beträge') await split.getByLabel('Betrag für Jonas').fill('12,50');
      if (method === 'Prozent') await split.getByLabel('Prozent für Jonas').fill('40');
      await scan(`a new expense split by ${method}`);
    }

    await page.getByLabel('Wer hat bezahlt?').selectOption({ label: 'Mehrere Personen' });
    await page.getByLabel('Jonas hat bezahlt').fill('25');
    await expect(page.getByLabel('Léa hat bezahlt')).toBeVisible();
    await scan('a new expense with several payers');

    await page.getByRole('combobox', { name: 'Währung' }).selectOption('CHF');
    const conversion = page.getByRole('group', { name: 'Umrechnung' });
    // With or without exchange rates on this instance
    await expect(conversion.getByText(/^1 CHF = |keinen Kurs/)).toBeVisible();
    await scan('CHF at the rate of the day');
    await conversion.getByRole('button', { name: 'Eigener Kurs' }).click();
    await conversion.getByLabel('1 CHF in EUR').fill('1,0652');
    await scan('CHF at an own rate');
    await conversion.getByRole('button', { name: 'Abgebucht' }).click();
    await conversion.getByLabel('Abgebuchter Betrag').fill('63,90');
    await scan('CHF as charged');

    await page.goto(`${g}/new`);
    await heading(page);
    await page.getByRole('button', { name: 'Speichern' }).click();
    await expect(page.getByText('Gib einen Betrag ein.')).toBeVisible();
    await scan('a new expense saved without anything');

    await page.goto(`${g}/balances`);
    await heading(page);
    for (const [row, record] of [[/^Du an Léa/, /als bezahlt eintragen$/], [/^Jonas an dich/, /als erhalten eintragen$/]] as const) {
      await page.getByRole('button', { name: row }).click();
      await expect(sheet(page).getByRole('link', { name: record })).toBeVisible();
      await scan(`settling ${row.source}`);
      await closeSheet(page);
    }
    await page.getByRole('button', { name: 'Wie kommt das zustande?' }).click();
    await expect(sheet(page).getByRole('link', { name: /Einkauf/ })).toBeVisible();
    await scan('where the balance comes from');
    await closeSheet(page);

    const gone = await addExpense(request, group.id, me, [me, jonas], { title: 'Parkschein', amount_cents: 600 });
    await page.goto(`${g}/entries/${gone.id}`);
    await heading(page);
    await page.getByRole('button', { name: 'Löschen', exact: true }).click();
    await confirmDialog(page, 'Löschen');
    const toast = page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Rückgängig' }) });
    await expect(toast).toContainText('Gelöscht');
    await scan('the message after deleting');
    await page.goto(`${g}/entries/${gone.id}`);
    await expect(page.getByRole('button', { name: 'Zurückholen' })).toBeVisible();
    await scan('a deleted expense');

    await page.goto(`${g}/recurring/new`);
    await heading(page);
    await scan('a new recurring expense');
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
  const settings = await groupWithSheets(browser, request);
  const invited = await request.post('/api/v1/admin/invitations', { data: { role: 'user', note: 'Nachbarin aus dem dritten Stock' } });
  expect(invited.status(), await invited.text()).toBe(201);
  const invitation = ((await invited.json()) as { id: number }).id;
  await page.setViewportSize({ width: 320, height: 640 });
  const overflow = (target: Page) =>
    target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  // The sheet scrolls by itself: its own width counts too
  const sheetOverflow = () => sheet(page).locator('.panel').evaluate((panel) => panel.scrollWidth - panel.clientWidth);
  for (const path of ['/admin', '/profile', settings.page]) {
    await page.goto(path);
    await heading(page);
    expect(await overflow(page), path).toBeLessThanOrEqual(0);
  }
  const admin = [`person-${settings.mika}`, `invitation-${invitation}`, 'invite', 'log'].map((name) => `/admin?open=${name}`);
  for (const path of [...admin, ...PROFILE_SHEETS.map((name) => `/profile?open=${name}`), ...settings.paths]) {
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
  const { group, me } = await createGroup(request);
  const nora = await addPerson(request, group.id, 'Nora');
  await addExpense(request, group.id, me, [me, nora], { title: 'Einkauf', amount_cents: 2400 });
  expect((await request.patch('/api/v1/auth/me', { data: { locale: 'en' } })).status()).toBe(200);
  try {
    const found: string[] = [];
    const g = `/g/${group.id}`;
    const paths = [g, `${g}/balances`, `${g}/history`, `${g}/settings`, `${g}/new`, `${g}/pay`, `${g}/recurring/new`, '/profile', '/admin'];
    for (const path of paths) {
      await page.goto(path);
      await heading(page);
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      found.push(...(await axeViolations(page, `en ${path}`)));
    }
    expect(found).toEqual([]);
  } finally {
    await request.patch('/api/v1/auth/me', { data: { locale: null } });
  }
});

test('after a change of page the focus is at the content and the page is announced', async ({ page, request }) => {
  const { group } = await createGroup(request);
  await page.goto(`/g/${group.id}`);
  await heading(page);
  // Not on the first load: the browser announces the page itself
  await expect(page.locator('#page-announcer')).toHaveText('');

  await page.getByRole('navigation', { name: 'Seiten' }).getByRole('link', { name: 'Salden' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Salden' })).toBeVisible();
  await expect(page.locator('main#content')).toBeFocused();
  await expect(page.locator('#page-announcer')).toHaveText('Salden');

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
