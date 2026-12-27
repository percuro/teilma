import { expect, test } from '@playwright/test';
import { closeSheet, confirmDialog, createHousehold, joinByInvite, openSetting, sheet } from './helpers';

test('switch the interface to English and back', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const saved = async () => ((await (await request.get('/api/v1/auth/me')).json()) as { locale: string | null }).locale;
  await page.goto('/profile');
  const language = await openSetting(page, /^Sprache/);
  // Chosen is saved: no button to press
  await language.getByRole('radio', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect.poll(saved).toBe('en');
  await language.getByRole('button', { name: 'Close' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();

  await page.goto(`/g/${group.id}/today`);
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('link')).toHaveText(['Today', 'Lists', 'Shares', 'Household']);

  await page.goto('/profile');
  await (await openSetting(page, /^Language/)).getByRole('radio', { name: 'Same as the browser' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await closeSheet(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Profil' })).toBeVisible();
  // Saved on the server, not only shown: the tests after this one read German
  await expect.poll(saved).toBeNull();
});

test('household settings: name, time zone and end of the day', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  const toast = page.getByRole('status').filter({ hasText: 'Gespeichert' });
  const stored = async () => (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as { timezone: string; day_end_hour: number };
  await page.goto(`/g/${group.id}/household`);
  const name = await openSetting(page, /^Name des Haushalts/);
  await name.getByLabel('Name des Haushalts').fill(`${group.name} neu`);
  await name.getByRole('button', { name: 'Speichern' }).click();
  await expect(toast).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: `${group.name} neu` })).toBeVisible();

  const zone = await openSetting(page, /^Zeitzone/);
  await zone.getByRole('combobox', { name: /^Zeitzone/ }).selectOption('Europe/Vienna');
  await zone.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(toast.first()).toBeVisible();

  // A choice among a few is saved as it is tapped
  const dayEnd = await openSetting(page, /^Der Tag endet um/);
  await dayEnd.getByRole('radio', { name: '2:00 Uhr nachts' }).click();
  await expect.poll(async () => (await stored()).day_end_hour).toBe(2);
  await closeSheet(page);
  await expect(page.getByRole('button', { name: 'Der Tag endet um 2:00 Uhr nachts' })).toBeVisible();
  const saved = await stored();
  expect([saved.timezone, saved.day_end_hour]).toEqual(['Europe/Vienna', 2]);

  // The profile lists the household under its new name and leads back to its members
  await page.goto('/profile');
  await page.getByRole('link', { name: `${group.name} neu Du verwaltest ihn` }).click();
  await expect(page.getByRole('heading', { name: 'Mitglieder' })).toBeVisible();
});

test('a setting opens and closes with the keyboard, and has an address', async ({ page }) => {
  await page.goto('/profile');
  const row = page.getByRole('button', { name: /^Geräte/ });
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(sheet(page).getByText('dieses Gerät')).toBeVisible();
  await expect(page).toHaveURL(/\?open=devices$/);
  await page.reload();
  await expect(sheet(page).getByText('dieses Gerät')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/profile$/);
  // An address that leads nowhere opens nothing
  await page.goto('/profile?open=nothing');
  await expect(row).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
});

test('the name is changed in its sheet', async ({ page, request }) => {
  const { display_name: before } = (await (await request.get('/api/v1/auth/me')).json()) as { display_name: string };
  await page.goto('/profile');
  const name = await openSetting(page, /^Name/);
  await name.getByLabel('Dein Anzeigename').fill('Anna Muster');
  await name.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Name Anna Muster' })).toBeVisible();
  expect((await request.patch('/api/v1/auth/me', { data: { display_name: before } })).status()).toBe(200);
});

test('removing a member asks for confirmation', async ({ page, request, browser }) => {
  const { group } = await createHousehold(request);
  const sam = await joinByInvite(browser, request, group.id, 'Sam');
  await sam.context.close();
  await page.goto(`/g/${group.id}/household`);
  const row = page.getByRole('main').locator('li', { hasText: 'Sam' });
  const member = await openSetting(page, /^Sam/);
  await member.getByRole('button', { name: /^Austragen/ }).click();
  await confirmDialog(page, 'Abbrechen');
  await expect(row).not.toContainText('ausgetreten');
  await member.getByRole('button', { name: /^Austragen/ }).click();
  await confirmDialog(page, 'Austragen');
  await expect(row).toContainText('ausgetreten');
});

test('a person without an account: add, rename and a personal link', async ({ page, request }) => {
  const { group } = await createHousehold(request);
  await page.goto(`/g/${group.id}/household`);
  const add = await openSetting(page, /^Person ohne Zugang/);
  await add.getByLabel('Name', { exact: true }).fill('Emma');
  await add.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(sheet(page)).toHaveCount(0);
  const row = page.getByRole('main').locator('li', { hasText: 'Emma' });
  await expect(row).toContainText('ohne Zugang');
  const member = await openSetting(page, /^Emma/);
  await member.getByRole('button', { name: 'Umbenennen' }).click();
  await member.getByLabel('Name', { exact: true }).fill('Emmi');
  await member.getByRole('button', { name: 'Speichern' }).click();
  // Back to the person, under the new name
  await expect(member.getByText('Emmi', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').locator('li', { hasText: 'Emmi' })).toBeVisible();
  await member.getByRole('button', { name: /^Link zum Übernehmen/ }).click();
  await member.getByRole('button', { name: 'Einladungslink erstellen' }).click();
  await expect(member.getByLabel('Link zum Übernehmen', { exact: true })).toHaveValue(/\/invite#/);
});
