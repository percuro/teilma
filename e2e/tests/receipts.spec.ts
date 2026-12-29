import { expect, test, type Page } from '@playwright/test';
import { addExpense, axeViolations, confirmDialog, createGroup, openMore, openSetting, receiptPhoto } from './helpers';

interface Receipt { id: number; width: number; height: number; content_type: string }

const photo = async (page: Page) => ({ name: 'beleg.jpg', mimeType: 'image/jpeg', buffer: await receiptPhoto(page) });
const show = (page: Page, number: number) => page.getByRole('button', { name: `Beleg ${number} groß ansehen` });
const receiptsOf = async (page: Page, group: number, entry: number) =>
  ((await (await page.request.get(`/api/v1/groups/${group}/entries/${entry}`)).json()) as { receipts: Receipt[] }).receipts;

test('an expense with a photo: attach, see large, delete', async ({ page, request }) => {
  const { group } = await createGroup(request);
  await page.goto(`/g/${group.id}/new`);
  await page.getByLabel('Betrag', { exact: true }).fill('12,10');
  await page.getByLabel('Wofür?').fill('Markt');
  await openMore(page);
  await page.getByTestId('receipt-library').setInputFiles(await photo(page));
  await expect(show(page, 1)).toBeVisible();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Gespeichert$/ })).toBeVisible();

  const row = page.getByRole('link', { name: /Markt/ });
  await expect(row).toContainText('mit Beleg');
  await row.click();
  await show(page, 1).click();
  const viewer = page.getByRole('dialog', { name: 'Beleg 1' });
  await expect(viewer.getByRole('img', { name: 'Beleg 1' })).toBeVisible();
  await expect.poll(() => viewer.getByRole('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(600);
  expect(await axeViolations(page, 'a receipt')).toEqual([]);
  await viewer.getByRole('button', { name: 'Schließen' }).click();
  await expect(viewer).toBeHidden();

  const entry = Number(page.url().split('/').pop());
  expect((await receiptsOf(page, group.id, entry)).map((r) => [r.width, r.height, r.content_type])).toEqual([[600, 800, 'image/jpeg']]);
  await page.getByRole('button', { name: 'Beleg 1 entfernen' }).click();
  await confirmDialog(page, 'Löschen');
  await expect(page.getByRole('status').filter({ hasText: 'Beleg gelöscht' })).toBeVisible();
  await expect(show(page, 1)).toHaveCount(0);
  expect(await receiptsOf(page, group.id, entry)).toEqual([]);
  await expect(page.getByRole('region', { name: 'Was sich geändert hat' })).toContainText('Beleg zu „Markt“ gelöscht');
});

test('photos of a saved expense go straight to the server, and fit a narrow phone', async ({ page, request }) => {
  const { group, me } = await createGroup(request);
  const entry = await addExpense(request, group.id, me, [me], { title: 'Baumarkt', amount_cents: 3200 });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/g/${group.id}/entries/${entry.id}`);
  await page.getByTestId('receipt-camera').setInputFiles(await photo(page));
  await expect(show(page, 1)).toBeVisible();
  await page.getByTestId('receipt-library').setInputFiles([await photo(page), await photo(page)]);
  await expect(show(page, 3)).toBeVisible();
  await expect.poll(async () => (await receiptsOf(page, group.id, entry.id)).length).toBe(3);
  await page.waitForLoadState('networkidle');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    expect(await axeViolations(page, `an expense with photos, ${scheme}`)).toEqual([]);
  }
  await page.goto(`/g/${group.id}/settings`);
  const downloads = await openSetting(page, /^Daten herunterladen/);
  await expect(downloads.getByRole('link', { name: 'Belegfotos (ZIP)' })).toHaveAttribute('href', `/api/v1/groups/${group.id}/receipts.zip`);
  await expect(downloads.getByRole('link', { name: 'Tabelle (CSV)' })).toHaveAttribute('href', `/api/v1/groups/${group.id}/export.csv?lang=de`);
  expect((await request.get(`/api/v1/groups/${group.id}/receipts.zip`)).headers()['content-type']).toBe('application/zip');
});
