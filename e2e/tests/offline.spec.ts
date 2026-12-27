import { expect, test } from '@playwright/test';
import { addExpense, createGroup } from './helpers';

test('without a connection the app starts with the group this device loaded last', async ({ page, request, context }) => {
  const { group, me } = await createGroup(request);
  await addExpense(request, group.id, me, [me], { title: 'Brennholz', amount_cents: 6500 });
  const kept = (text: string) => page.evaluate((part) => localStorage.getItem('app:cache')?.includes(part) ?? false, text);
  // The list has been loaded once and is kept (written shortly after loading), then the page of the group
  await page.goto(`/g/${group.id}`);
  await expect(page.getByRole('main').getByRole('link', { name: /Brennholz/ })).toBeVisible();
  await expect.poll(() => kept('Brennholz')).toBe(true);
  await page.goto(`/g/${group.id}/settings`);
  await expect(page.getByRole('heading', { level: 1, name: group.name })).toBeVisible();
  // The service worker has the app's files (it takes over from the next page load on),
  // the offline cache has the account, the group and its latest entries
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await expect.poll(() => kept(group.name)).toBe(true);
  await expect.poll(() => kept('Brennholz')).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('Offline: Du siehst den Stand')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: group.name })).toBeVisible();
  await page.getByRole('navigation', { name: 'Bereiche' }).getByRole('link', { name: 'Ausgaben' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Ausgaben' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: /Brennholz/ })).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByText('Offline: Du siehst den Stand')).toBeHidden();
});
