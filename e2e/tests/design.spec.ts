import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anonymousPage, APP_NAME, createHousehold, fillHousehold, openSetting } from './helpers';

/** The pages of a household with something in it, and the profile. */
async function pagesOf(page: Page) {
  const { group } = await createHousehold(page.request);
  // A child without an account, with an open personal link
  const added = await page.request.post(`/api/v1/groups/${group.id}/members`, { data: { display_name: 'Emma' } });
  expect(added.status()).toBe(201);
  const child = ((await added.json()) as { members: { user_id: number; display_name: string }[] }).members.find((m) => m.display_name === 'Emma')!;
  expect((await page.request.post(`/api/v1/groups/${group.id}/members/${child.user_id}/invite`)).status()).toBe(201);
  const { list, tasks } = await fillHousehold(page.request, group.id, group.members[0].user_id, child.user_id);
  // Something in the log for the distribution
  const done = await page.request.post(`/api/v1/groups/${group.id}/tasks/${tasks.child.id}/done`, { data: { version: tasks.child.version } });
  expect(done.status()).toBe(200);
  const g = `/g/${group.id}`;
  return [
    `${g}/today`, `${g}/lists`, `${g}/lists/${list.id}`, `${g}/tasks/${tasks.turns.id}`, `${g}/tasks/new`,
    `${g}/distribution`, `${g}/household`, '/profile',
  ];
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

for (const scheme of ['light', 'dark'] as const) {
  test(`no accessibility violations in the ${scheme} scheme (WCAG 2.2 AA)`, async ({ page, browser }) => {
    // Every page of a household, each checked by axe: WebKit takes about half a minute
    test.setTimeout(90_000);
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
  const [today] = await pagesOf(page);
  await open(page, today);
  await expect(page).toHaveTitle(`Heute · ${APP_NAME}`);

  const navigation = page.getByRole('navigation', { name: 'Bereiche' });
  const position = () => navigation.evaluate((element) => getComputedStyle(element).position);
  // Phone and tablet: at the bottom, within reach of the thumb; wide window: in the top bar
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, today);
  expect(await position()).toBe('fixed');
  // Fixed alone is not enough: inside an element with a filter it would hang from that one
  expect((await navigation.boundingBox())!.y).toBeGreaterThan(600);
  await expect(navigation.getByRole('link')).toHaveText(['Heute', 'Listen', 'Verteilung', 'Haushalt']);
  await expect(navigation.getByRole('link', { name: 'Heute' })).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 1000, height: 800 });
  expect(await position()).toBe('static');
});

test('a household opens with what is due; an unknown one says so', async ({ page }) => {
  const [today] = await pagesOf(page);
  await page.goto(today.replace('/today', ''));
  await expect(page).toHaveURL(new RegExp(`${today}$`));
  // The start page remembers the household opened last
  await page.goto('/');
  await expect(page).toHaveURL(new RegExp(`${today}$`));

  await page.goto('/g/999999/today');
  await expect(page.getByText('Diesen Haushalt gibt es nicht')).toBeVisible();
  await page.getByRole('link', { name: 'Zur Startseite' }).click();
  await expect(page).toHaveURL(new RegExp(`${today}$`));
});

test('light or dark is chosen in the profile, for this device', async ({ page }) => {
  await createHousehold(page.request);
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
test('pictures of every page', async ({ page }) => {
  const folder = process.env.E2E_SHOTS;
  test.skip(!folder, 'E2E_SHOTS is not set');
  test.setTimeout(150_000);
  const pages = await pagesOf(page);
  for (const [name, width, colorScheme] of [['phone-light', 390, 'light'], ['phone-dark', 390, 'dark'], ['wide-light', 1100, 'light']] as const) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 900 });
    for (const [index, path] of [...pages, `${pages[0]}?tab=week`].entries()) {
      await open(page, path);
      await page.waitForTimeout(900);
      await page.screenshot({ path: `${folder}/${index}-${name}.png`, fullPage: true });
    }
    await open(page, pages[0]);
    await page.getByRole('button', { name: /^Bad putzen/ }).first().click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${folder}/sheet-${name}.png` });
    await page.keyboard.press('Escape');
  }
});
