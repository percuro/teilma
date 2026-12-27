import { expect, test } from '@playwright/test';
import { addExpense, addPerson, anonymousPage, axeViolations, createGroup, fillAccount, uniqueUsername } from './helpers';

test('a person without an account: part of an expense, later they take their place over with a link', async ({ page, request, browser }) => {
  const { group, me } = await createGroup(request);
  const emma = await addPerson(request, group.id, 'Emma');
  await addExpense(request, group.id, me, [me, emma], { title: 'Kinokarten', amount_cents: 2400 });
  const balanceOfEmma = async () => {
    const response = await request.get(`/api/v1/groups/${group.id}/balances`);
    const { people } = (await response.json()) as { people: { user_id: number; balance_cents: number }[] };
    return people.find((p) => p.user_id === emma)!.balance_cents;
  };
  expect(await balanceOfEmma()).toBe(-1200);

  const link = await request.post(`/api/v1/groups/${group.id}/members/${emma}/invite`);
  expect(link.status()).toBe(201);
  const { url } = (await link.json()) as { url: string };

  // Emma opens the personal link: the page says whose place it is, the name is filled in
  const child = await anonymousPage(browser);
  await child.page.goto(url);
  await expect(child.page.getByRole('heading', { level: 1, name: /als Emma$/ })).toBeVisible();
  await expect(child.page.getByLabel('Dein Name')).toHaveValue('Emma');
  expect(await axeViolations(child.page, 'take over')).toEqual([]);
  await fillAccount(child.page, 'Emma', uniqueUsername());
  await child.page.getByRole('button', { name: 'Zugang anlegen und Platz übernehmen' }).click();
  await expect(child.page.getByRole('navigation', { name: 'Bereiche' })).toBeVisible();

  // What was entered with her is hers now
  const meId = ((await (await child.context.request.get('/api/v1/auth/me')).json()) as { id: number }).id;
  expect(meId).toBe(emma);
  await child.page.goto(`/g/${group.id}`);
  await expect(child.page.getByRole('main').getByRole('link', { name: /Kinokarten/ })).toBeVisible();
  expect(await balanceOfEmma()).toBe(-1200);
  const members = (await (await request.get(`/api/v1/groups/${group.id}`)).json()).members as { user_id: number; placeholder: boolean }[];
  expect(members.find((m) => m.user_id === emma)!.placeholder).toBe(false);

  // The link works once
  const again = await anonymousPage(browser);
  await again.page.goto(url);
  await expect(again.page.getByRole('alert')).toContainText(/ungültig|abgelaufen/);
  await again.context.close();
  await child.context.close();
});
