import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addExpense, addPerson, createGroup, groupToday, joinByInvite, openDivision, openMore } from './helpers';

interface Entry {
  id: number;
  title: string;
  amount_cents: number;
  total_cents: number;
  currency: string;
  category: string;
  rate: string | null;
  rate_source: string;
  payers: { user_id: number; total_cents: number }[];
  shares: { user_id: number; total_cents: number }[];
}

const entriesOf = async (request: APIRequestContext, groupId: number) =>
  ((await (await request.get(`/api/v1/groups/${groupId}/entries`)).json()) as { items: Entry[] }).items;

/** A group of three: the e2e account, and two people others enter for. */
async function groupOfThree(request: APIRequestContext) {
  const { group, me } = await createGroup(request);
  const jonas = await addPerson(request, group.id, 'Jonas');
  const lea = await addPerson(request, group.id, 'Lea');
  return { group, me, jonas, lea, myName: group.members[0].display_name };
}

async function newExpense(page: Page, groupId: number, title: string, amount: string) {
  await page.goto(`/g/${groupId}/new`);
  await page.getByLabel('Betrag', { exact: true }).fill(amount);
  await page.getByLabel('Wofür?').fill(title);
}

async function save(page: Page) {
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Gespeichert' })).toBeVisible();
}

const way = (page: Page, name: string) => page.getByRole('group', { name: 'Wie wird geteilt?' }).getByRole('button', { name, exact: true });

test('the first expense: in equal parts, down to the last cent', async ({ page, request }) => {
  const { group, me, jonas, lea } = await groupOfThree(request);
  await page.goto(`/g/${group.id}`);
  await expect(page.getByText('Noch keine Ausgaben')).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Ausgabe eintragen' }).click();
  await page.getByLabel('Betrag', { exact: true }).fill('10');
  await page.getByLabel('Wofür?').fill('Brot und Käse');
  // What is usual is one sentence, and what it means for whoever looks
  const sentence = page.locator('summary').filter({ hasText: 'Du hast bezahlt, für alle gleich' });
  await expect(sentence).toContainText(/Dein Anteil: €\s3,3[34]/);
  await expect(page.getByLabel('Wer hat bezahlt?')).toBeHidden();
  await openMore(page);
  await page.getByLabel('Kategorie').selectOption({ label: 'Lebensmittel' });
  await openDivision(page);
  await expect(page.getByRole('figure')).toContainText(/So wird geteilt: .*Jonas €\s3,3[34]/);
  await save(page);

  const [entry] = await entriesOf(request, group.id);
  expect(entry).toMatchObject({ title: 'Brot und Käse', amount_cents: 1000, category: 'groceries', payers: [{ user_id: me, total_cents: 1000 }] });
  expect(entry.shares.map((s) => s.user_id).sort()).toEqual([me, jonas, lea].sort());
  expect(entry.shares.map((s) => s.total_cents).sort()).toEqual([333, 333, 334]);

  // In the list, with what it means for whoever looks
  const row = page.getByRole('link', { name: /Brot und Käse/ });
  await expect(row).toContainText('€ 10,00 von dir');
  await expect(row).toContainText(/bekommst €\s6,6[67]/);
  await row.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Brot und Käse' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem').filter({ hasText: 'Jonas' })).toContainText(/Anteil €\s3,3[34]/);
});

test('someone who was not there is left out', async ({ page, request }) => {
  const { group, me, jonas } = await groupOfThree(request);
  await newExpense(page, group.id, 'Kino', '24,00');
  await openDivision(page);
  await page.getByRole('checkbox', { name: /^Lea/ }).uncheck();
  await page.getByLabel('Wer hat bezahlt?').selectOption({ label: 'Jonas' });
  await save(page);
  const [entry] = await entriesOf(request, group.id);
  expect(entry.payers).toMatchObject([{ user_id: jonas, total_cents: 2400 }]);
  expect(entry.shares).toMatchObject([{ user_id: me, total_cents: 1200 }, { user_id: jonas, total_cents: 1200 }]);
  await expect(page.getByRole('link', { name: /Kino/ })).toContainText('schuldest € 12,00');
});

test('amounts, percent and shares, with the rest spread at a tap', async ({ page, request }) => {
  const { group, me, jonas, lea, myName } = await groupOfThree(request);
  const shares = async (title: string) => {
    const entry = (await entriesOf(request, group.id)).find((e) => e.title === title)!;
    return [me, jonas, lea].map((id) => entry.shares.find((s) => s.user_id === id)?.total_cents ?? 0);
  };

  await newExpense(page, group.id, 'Restaurant', '50,00');
  await openDivision(page);
  await way(page, 'Beträge').click();
  await page.getByLabel(`Betrag für ${myName}`).fill('20');
  await expect(page.getByText('Noch € 30,00 offen')).toBeVisible();
  // As long as something is open, it is not saved
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page).toHaveURL(/\/new$/);
  await page.getByRole('button', { name: 'Rest gleich verteilen' }).click();
  await expect(page.getByLabel('Betrag für Lea')).toHaveValue('15');
  await save(page);
  expect(await shares('Restaurant')).toEqual([2000, 1500, 1500]);

  await newExpense(page, group.id, 'Strom', '80,00');
  await openDivision(page);
  await way(page, 'Prozent').click();
  await page.getByLabel(`Prozent für ${myName}`).fill('50');
  await page.getByLabel('Prozent für Jonas').fill('62,5');
  await expect(page.getByText('12,5 % zu viel')).toBeVisible();
  await page.getByLabel('Prozent für Jonas').fill('37,5');
  await page.getByLabel('Prozent für Lea').fill('12,5');
  await save(page);
  expect(await shares('Strom')).toEqual([4000, 3000, 1000]);

  // Two for the couple, one for the third: only one number changes
  await newExpense(page, group.id, 'Hütte', '90,00');
  await openDivision(page);
  await way(page, 'Anteile').click();
  await expect(page.getByLabel('Anteile für Jonas')).toHaveValue('1');
  await page.getByLabel('Anteile für Jonas').fill('2');
  await page.getByLabel('Anteile für Lea').fill('');
  await save(page);
  expect(await shares('Hütte')).toEqual([3000, 6000, 0]);
});

test('several people paid', async ({ page, request }) => {
  const { group, me, jonas, myName } = await groupOfThree(request);
  await newExpense(page, group.id, 'Geschenk', '45,00');
  await openDivision(page);
  await page.getByLabel('Wer hat bezahlt?').selectOption({ label: 'Mehrere Personen' });
  // What is typed already stands for whoever paid until now
  await expect(page.getByLabel(`${myName} hat bezahlt`)).toHaveValue('45,00');
  await page.getByLabel(`${myName} hat bezahlt`).fill('30');
  await expect(page.getByText('Noch € 15,00 offen')).toBeVisible();
  await page.getByLabel('Jonas hat bezahlt').fill('15');
  await save(page);
  const [entry] = await entriesOf(request, group.id);
  expect(entry.payers).toMatchObject([{ user_id: me, total_cents: 3000 }, { user_id: jonas, total_cents: 1500 }]);
  await expect(page.getByRole('link', { name: /Geschenk/ })).toContainText('€ 45,00 von 2 Personen');
});

test('another currency: with an own rate, or with what the bank charged', async ({ page, request }) => {
  const { group } = await groupOfThree(request);
  await newExpense(page, group.id, 'Skipass', '150,00');
  await page.getByLabel('Währung').selectOption('CHF');
  const conversion = page.getByRole('group', { name: 'Umrechnung' });
  // This instance asks nobody for rates (EXCHANGE_RATES=off)
  await expect(conversion).toContainText('Für CHF gibt es an diesem Tag keinen Kurs');
  await conversion.getByRole('button', { name: 'Eigener Kurs' }).click();
  await conversion.getByLabel('1 CHF in EUR').fill('1,07');
  await expect(conversion).toContainText('Das sind € 160,50');
  await save(page);
  await expect(page.getByRole('link', { name: /Skipass/ })).toContainText('CHF 150,00 von dir');

  await newExpense(page, group.id, 'Fondue', '80,00');
  await page.getByLabel('Währung').selectOption('CHF');
  await conversion.getByRole('button', { name: 'Abgebucht' }).click();
  await conversion.getByLabel('Abgebuchter Betrag').fill('86,12');
  await save(page);
  const entries = await entriesOf(request, group.id);
  expect(entries.find((e) => e.title === 'Skipass')).toMatchObject({ currency: 'CHF', amount_cents: 15000, total_cents: 16050, rate_source: 'manual' });
  expect(entries.find((e) => e.title === 'Fondue')).toMatchObject({ currency: 'CHF', amount_cents: 8000, total_cents: 8612, rate_source: 'total' });
});

test('the rate of the day is shown before saving', async ({ page, request }) => {
  const { group } = await groupOfThree(request);
  const today = await groupToday(request, group.id);
  // The rate comes from the server; here it answers as if it had asked the central bank
  await page.route('**/api/v1/groups/*/rate?*', (route) => route.fulfill({ json: { currency: 'SEK', date: today, rate: '0.0875', rate_date: today } }));
  await newExpense(page, group.id, 'Zimtschnecken', '200');
  await page.getByLabel('Währung').selectOption('SEK');
  const conversion = page.getByRole('group', { name: 'Umrechnung' });
  await expect(conversion).toContainText('1 SEK = 0,0875 EUR (EZB,');
  await expect(conversion).toContainText('Das sind € 17,50');
});

test('what is missing is said, and the first of it is where the cursor goes', async ({ page, request }) => {
  const { group } = await groupOfThree(request);
  await page.goto(`/g/${group.id}/new`);
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Gib einen Betrag ein.')).toBeVisible();
  await expect(page.getByLabel('Betrag', { exact: true })).toBeFocused();
  await page.getByLabel('Betrag', { exact: true }).fill('12,3x');
  await expect(page.getByLabel('Betrag', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Betrag', { exact: true }).fill('12,30');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Schreib dazu, wofür es war.')).toBeVisible();
  await expect(page.getByLabel('Wofür?')).toBeFocused();
  await page.getByLabel('Wofür?').fill('Eis');
  await openDivision(page);
  await page.getByRole('button', { name: 'Niemand' }).click();
  // Closed again, it opens by itself: what is missing has to be seen
  await page.locator('summary').filter({ hasText: 'Du hast bezahlt, für niemanden' }).click();
  await expect(page.getByLabel('Wer hat bezahlt?')).toBeHidden();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Wähle mindestens eine Person.')).toBeVisible();
  expect(await entriesOf(request, group.id)).toEqual([]);
});

test('a receipt is added up in the amount, and the category follows what was entered before', async ({ page, request }) => {
  const { group, me, jonas } = await groupOfThree(request);
  await addExpense(request, group.id, me, [me, jonas], { title: 'Bäckerei', amount_cents: 500, category: 'groceries' });
  await page.goto(`/g/${group.id}/new`);
  await expect(page.getByLabel('Betrag', { exact: true })).toBeFocused();
  await page.keyboard.type('4,20+1,30*2');
  await expect(page.locator('#field-amount-note')).toContainText(/€\s6,80/);
  await page.getByLabel('Wofür?').fill('Bäckerei');
  await expect(page.locator('summary').filter({ hasText: /^Mehr/ })).toContainText('Heute · Lebensmittel · ohne Beleg');
  await save(page);
  expect((await entriesOf(request, group.id))[0]).toMatchObject({ title: 'Bäckerei', amount_cents: 680, category: 'groceries' });
});

test('from the icon of the app to the form, and over to the other group with what is typed', async ({ page, request }) => {
  const { group: first } = await createGroup(request);
  const { group: second } = await createGroup(request);
  await page.goto(`/g/${first.id}/new`);
  await page.getByLabel('Betrag', { exact: true }).fill('18');
  await page.getByLabel('Wofür?').fill('Kerzen');
  await page.getByRole('combobox', { name: 'Gruppe', exact: true }).selectOption({ label: second.name });
  await expect(page).toHaveURL(new RegExp(`/g/${second.id}/new$`));
  await expect(page.getByLabel('Betrag', { exact: true })).toHaveValue('18');
  await expect(page.getByLabel('Wofür?')).toHaveValue('Kerzen');
  await save(page);
  expect(await entriesOf(request, first.id)).toEqual([]);
  expect((await entriesOf(request, second.id)).map((e) => e.title)).toEqual(['Kerzen']);
  // The shortcut goes to the group of the last expense
  await page.goto('/?open=add');
  await expect(page).toHaveURL(new RegExp(`/g/${second.id}/new$`));
  await expect(page.getByLabel('Betrag', { exact: true })).toHaveValue('');
});

test('search and filter find an entry, and "back" finds the same list', async ({ page, request }) => {
  const { group, me, jonas, lea } = await groupOfThree(request);
  await addExpense(request, group.id, me, [me, jonas], { title: 'Wocheneinkauf', amount_cents: 6200, category: 'groceries' });
  await addExpense(request, group.id, jonas, [me, jonas], { title: 'Pizza', amount_cents: 2600, category: 'eating_out' });
  await addExpense(request, group.id, lea, [lea, jonas], { title: 'Pizzastein', amount_cents: 3900, category: 'household' });
  await page.goto(`/g/${group.id}`);
  const rows = page.getByRole('main').getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Pizzastein' })).toContainText('nicht beteiligt');

  await page.getByRole('searchbox', { name: 'Suchen' }).fill('pizza');
  await expect(rows).toHaveCount(2);
  await expect(page).toHaveURL(/q=pizza/);
  await page.getByRole('button', { name: 'Filtern' }).click();
  const filter = page.getByRole('dialog');
  await filter.getByLabel('Beteiligt').selectOption({ label: 'Lea' });
  await filter.getByRole('button', { name: 'Filtern' }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('link', { name: /Pizzastein/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pizzastein' })).toBeVisible();
  await page.goBack();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('searchbox', { name: 'Suchen' })).toHaveValue('pizza');

  await page.getByRole('searchbox', { name: 'Suchen' }).fill('Sauna');
  await expect(page.getByText('Nichts gefunden')).toBeVisible();
  await page.getByRole('button', { name: 'Alles zeigen' }).click();
  await expect(rows).toHaveCount(3);
});

test('older entries come at a tap', async ({ page, request }) => {
  const { group, me, jonas } = await groupOfThree(request);
  for (let number = 1; number <= 55; number += 1) {
    await addExpense(request, group.id, me, [me, jonas], { title: `Kaffee ${number}`, amount_cents: 300 });
  }
  await page.goto(`/g/${group.id}`);
  const rows = page.getByRole('main').getByRole('listitem');
  await expect(page.getByRole('link', { name: /Kaffee 55 / })).toBeVisible();
  await expect(page.getByRole('link', { name: /Kaffee 1 / })).toHaveCount(0);
  const before = await rows.count();
  await page.getByRole('button', { name: 'Ältere zeigen' }).click();
  await expect(rows).toHaveCount(55);
  expect(before).toBeLessThan(55);
  await expect(page.getByRole('button', { name: 'Ältere zeigen' })).toHaveCount(0);
});

test('everyone in the group sees the same, and nobody else sees anything', async ({ browser, page, request }) => {
  const { group, me } = await createGroup(request);
  const mika = await joinByInvite(browser, request, group.id, 'Mika');
  const { members } = (await (await request.get(`/api/v1/groups/${group.id}`)).json()) as { members: { user_id: number; display_name: string }[] };
  const mikaId = members.find((m) => m.display_name === 'Mika')!.user_id;
  const entry = await addExpense(request, group.id, me, [me, mikaId], { title: 'Heizöl', amount_cents: 80000 });
  await mika.page.goto(`/g/${group.id}`);
  await expect(mika.page.getByRole('link', { name: /Heizöl/ })).toContainText('schuldest € 400,00');

  const { group: other } = await createGroup(request);
  for (const path of ['', '/entries', '/balances', '/audit', '/recurring', '/export.json']) {
    expect((await mika.context.request.get(`/api/v1/groups/${other.id}${path}`)).status(), path).toBe(404);
  }
  // An entry of one group is not found under another
  expect((await request.get(`/api/v1/groups/${other.id}/entries/${entry.id}`)).status()).toBe(404);
  await mika.page.goto(`/g/${other.id}`);
  await expect(mika.page.getByText(/gibt es nicht/)).toBeVisible();
  await mika.context.close();
  await page.close();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the number keys have no plus, so there is a button for it', async ({ page, request }) => {
    const { group } = await createGroup(request);
    await page.goto(`/g/${group.id}/new`);
    const amount = page.getByLabel('Betrag', { exact: true });
    await expect(page.getByRole('button', { name: 'Plus' })).toBeDisabled();
    await amount.fill('4,20');
    await page.getByRole('button', { name: 'Plus' }).tap();
    await expect(amount).toBeFocused();
    await page.keyboard.type('1,30');
    await expect(page.locator('#field-amount-note')).toContainText(/€\s5,50/);
  });
});
