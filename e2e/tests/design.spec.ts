import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { addPerson, anonymousPage, APP_NAME, createGroup, fillGroup, groupToday, openSetting } from './helpers';

/** The pages of a group with something of everything in it, and those around it. */
async function pagesOf(page: Page) {
  const { group, me } = await createGroup(page.request);
  const jonas = await addPerson(page.request, group.id, 'Jonas');
  const lea = await addPerson(page.request, group.id, 'Léa');
  expect((await page.request.post(`/api/v1/groups/${group.id}/members/${lea}/invite`)).status()).toBe(201);
  const { dinner, hotel, payment, recurring } = await fillGroup(page.request, group.id, me, jonas, lea);
  // A second look at the dinner, so that its history has a change
  const changed = await page.request.get(`/api/v1/groups/${group.id}/entries/${dinner.id}`);
  const { version } = (await changed.json()) as { version: number };
  const update = await page.request.put(`/api/v1/groups/${group.id}/expenses/${dinner.id}`, {
    data: {
      title: 'Abendessen am See', amount_cents: 7950, currency: 'EUR', category: 'eating_out', date: await groupToday(page.request, group.id), note: 'Mit Trinkgeld',
      method: 'amounts', payers: [{ user_id: jonas, amount_cents: 7950 }],
      shares: [{ user_id: me, value: 2650 }, { user_id: jonas, value: 3500 }, { user_id: lea, value: 1800 }], version,
    },
  });
  expect(update.status(), await update.text()).toBe(200);
  const g = `/g/${group.id}`;
  return [
    g, `${g}/balances`, `${g}/history`, `${g}/settings`, `${g}/new`, `${g}/entries/${dinner.id}`, `${g}/entries/${hotel.id}`, `${g}/entries/${payment.id}`,
    `${g}/entries/${hotel.id}/edit`, `${g}/pay`, `${g}/recurring`, `${g}/recurring/${recurring.id}`, '/', '/profile',
  ];
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

for (const scheme of ['light', 'dark'] as const) {
  test(`no accessibility violations in the ${scheme} scheme (WCAG 2.2 AA)`, async ({ page, browser }) => {
    // Every page of a group, each checked by axe: WebKit takes about half a minute
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme: scheme });
    const found: string[] = [];
    const scan = async (target: Page, path: string) => {
      await open(target, path);
      const result = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      found.push(...result.violations.map((v) => `${path}: ${v.id} (${v.nodes.length}) ${v.nodes[0].target.join(' ')}`));
    };
    for (const path of await pagesOf(page)) await scan(page, path);

    const anonymous = await anonymousPage(browser);
    await anonymous.page.emulateMedia({ colorScheme: scheme });
    await scan(anonymous.page, '/');
    await anonymous.context.close();
    expect(found).toEqual([]);
  });
}

test('every page fits a window 320 px wide without scrolling sideways', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of await pagesOf(page)) {
    await open(page, path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test('the window title follows the page, the navigation follows the width', async ({ page }) => {
  const [expenses] = await pagesOf(page);
  await open(page, `${expenses}/balances`);
  await expect(page).toHaveTitle(`Salden · ${APP_NAME}`);

  const navigation = page.getByRole('navigation', { name: 'Bereiche' });
  const position = () => navigation.evaluate((element) => getComputedStyle(element).position);
  // Phone and tablet: at the bottom, within reach of the thumb; wide window: in the top bar
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, expenses);
  expect(await position()).toBe('fixed');
  // Fixed alone is not enough: inside an element with a filter it would hang from that one
  expect((await navigation.boundingBox())!.y).toBeGreaterThan(600);
  await expect(navigation.getByRole('link')).toHaveText(['Ausgaben', 'Salden', '', 'Verlauf', 'Gruppe']);
  await expect(navigation.getByRole('link', { name: 'Ausgaben' })).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 1000, height: 800 });
  expect(await position()).toBe('static');
  await navigation.getByRole('link', { name: 'Ausgabe eintragen' }).click();
  await expect(page).toHaveURL(new RegExp(`${expenses}/new$`));
});

test('the start leads into a group; an unknown one says so', async ({ page }) => {
  const { group } = await createGroup(page.request);
  await page.goto('/');
  await page.getByRole('link', { name: group.name }).click();
  await expect(page).toHaveURL(new RegExp(`/g/${group.id}$`));

  await page.goto('/g/999999');
  await expect(page.getByText('Diese Gruppe gibt es nicht')).toBeVisible();
  await page.getByRole('link', { name: 'Zur Startseite' }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('light or dark is chosen in the profile, for this device', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page, '/profile');
  const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  const light = await background();
  const choice = await openSetting(page, 'Darstellung Wie das Gerät');
  await choice.getByRole('radio', { name: 'Dunkel' }).click();
  await expect.poll(background).not.toBe(light);
  await page.reload();
  await expect.poll(background).not.toBe(light);
  // The sheet has an address: it is open again after loading
  await choice.getByRole('radio', { name: 'Wie das Gerät' }).click();
  await expect.poll(background).toBe(light);
});

// E2E_SHOTS=<folder>: pictures of every page, to look at by hand
for (const [name, width, colorScheme] of [['phone-light', 390, 'light'], ['phone-dark', 390, 'dark'], ['wide-light', 1100, 'light']] as const) {
  test(`pictures of every page, ${name}`, async ({ page }) => {
    const folder = process.env.E2E_SHOTS;
    test.skip(!folder, 'E2E_SHOTS is not set');
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 900 });
    for (const [index, path] of (await pagesOf(page)).entries()) {
      await open(page, path);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${folder}/${String(index).padStart(2, '0')}-${name}.png`, fullPage: true });
    }
  });
}
