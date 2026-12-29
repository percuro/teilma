import { describe, expect, it } from 'vitest';
import { balancesOf, guessPerson, readCsv, readSplitwise } from './splitwise';

const HEAD = 'Date,Description,Category,Cost,Currency,Ann Berg,Bob,Cleo';
const file = (...rows: string[]) => [HEAD, '', ...rows].join('\n');
const only = (row: string) => readSplitwise(file(row))!.entries[0];

describe('the table of Splitwise', () => {
  it('becomes entries with the same balances', () => {
    const taken = readSplitwise(file(
      '2025-01-03,Billa,Groceries,30.00,EUR,20.00,-10.00,-10.00',
      '2025-01-04,"Pizza, ""gro\u00df""",Dining out,45.00,EUR,-15.00,30.00,-15.00',
      '2025-01-09,Bob paid Ann B.,Payment,5.00,EUR,-5.00,5.00,0.00',
      '',
      '2025-01-10,Total balance, , ,EUR,0.00,25.00,-25.00',
    ))!;
    expect(taken).toMatchObject({ currency: 'EUR', others: [], names: ['Ann Berg', 'Bob', 'Cleo'], skipped: [] });
    expect(taken.entries).toEqual([
      { kind: 'expense', date: '2025-01-03', title: 'Billa', category: 'groceries', payers: [[0, 3000]], shares: [[0, 1000], [1, 1000], [2, 1000]] },
      { kind: 'expense', date: '2025-01-04', title: 'Pizza, "gro\u00df"', category: 'eating_out', payers: [[1, 4500]], shares: [[1, 1500], [0, 1500], [2, 1500]] },
      { kind: 'payment', date: '2025-01-09', title: null, category: 'other', payers: [[1, 500]], shares: [[0, 500]] },
    ]);
    expect(balancesOf(taken)).toEqual([0, 2500, -2500]);
  });

  it('gives the rest to whoever is owed most when several paid', () => {
    // Ann paid 60, Bob 40, each owes a third of 100
    expect(only('2025-02-01,Hut,Rent,100.00,EUR,26.67,6.67,-33.34')).toMatchObject({ payers: [[0, 9333], [1, 667]], shares: [[0, 6666], [2, 3334]] });
  });

  it('knows an expense somebody has no part in, and a gift', () => {
    expect(only('2025-02-01,For Bob,General,12.00,EUR,12.00,-12.00,0')).toMatchObject({ kind: 'expense', category: 'other', payers: [[0, 1200]], shares: [[1, 1200]] });
    expect(only('2025-02-01,,Gifts,12.00,EUR,12.00,-12.00,')).toMatchObject({ title: 'Gifts', category: 'gifts' });
  });

  it('puts cents lost in rounding where they do no harm, and always adds up', () => {
    const entry = only('2025-02-01,Bus,Bus/train,10.00,EUR,10.00,-5.01,-5.00');
    expect(entry).toMatchObject({ payers: [[0, 1000]], shares: [[1, 500], [2, 500]] });
    const other = only('2025-02-01,Bus,Bus/train,10.00,EUR,6.66,-3.33,-3.34');
    expect(other.shares.reduce((all, [, cents]) => all + cents, 0)).toBe(1000);
  });

  it('says what it leaves out', () => {
    const taken = readSplitwise(file(
      '2025-01-03,Billa,Groceries,30.00,EUR,20.00,-10.00,-10.00',
      '2025-01-04,Mine alone,General,8.00,EUR,0.00,0.00,0.00',
      '2025-01-05,Wrong,General,8.00,EUR,8.00,-1.00,0.00',
      '5.1.2025,No day,General,8.00,EUR,8.00,-8.00,0.00',
      '2025-01-06,Taxi,Taxi,20.00,USD,10.00,-10.00,0.00',
      '2025-01-07,Sushi,Dining out,2000,JPY,1000,-1000,0',
      '2025-01-08,Bagel,Dining out,4.00,USD,2.00,-2.00,0.00',
    ).replace('30.00', '"1,230.00"').replace('20.00,-10.00,-10.00', '"1,220.00",-610.00,-610.00'))!;
    expect(taken.entries.map((entry) => entry.title)).toEqual(['Billa']);
    expect(taken.entries[0].payers).toEqual([[0, 123_000]]);
    expect(taken.skipped).toEqual([{ line: 4, title: 'Mine alone' }, { line: 5, title: 'Wrong' }, { line: 6, title: 'No day' }]);
    expect(taken.others).toEqual([{ currency: 'USD', count: 2 }, { currency: 'JPY', count: 1 }]);
  });

  it('leaves out what is still to come', () => {
    const rows = file('2025-01-03,Now,General,2.00,EUR,1.00,-1.00,0', '2025-01-05,Later,General,2.00,EUR,1.00,-1.00,0');
    expect(readSplitwise(rows, '2025-01-04')).toMatchObject({ entries: [{ title: 'Now' }], skipped: [{ title: 'Later' }] });
  });

  it('is recognised, and nothing else is', () => {
    expect(readSplitwise('')).toBeNull();
    expect(readSplitwise('a,b,c\n1,2,3')).toBeNull();
    expect(readSplitwise(file('2025-01-07,Sushi,Dining out,2000,JPY,1000,-1000,0'))).toBeNull();
    expect(readSplitwise(file())).toBeNull();
    // Saved again by a spreadsheet
    const again = readSplitwise('\ufeffDatum;Beschreibung;Kategorie;Kosten;W\u00e4hrung;Ann;Bob\r\n2025-01-03;Miete;Miete;700,50;EUR;350,25;-350,25\r\n');
    expect(again?.entries).toMatchObject([{ title: 'Miete', category: 'rent', payers: [[0, 70_050]], shares: [[0, 35_025], [1, 35_025]] }]);
  });
});

it('reads quotes, line breaks inside them and the line a row starts at', () => {
  expect(readCsv('a,"b\nc"\r\n\r\n"x""y",\n')).toEqual([{ line: 1, cells: ['a', 'b\nc'] }, { line: 4, cells: ['x"y', ''] }]);
});

it('finds who is meant', () => {
  const members = [{ user_id: 1, display_name: 'Ann' }, { user_id: 2, display_name: 'Bob Stein' }, { user_id: 3, display_name: 'Bob Wald' }];
  expect(guessPerson('ann berg', members)?.user_id).toBe(1);
  expect(guessPerson('Bob Wald', members)?.user_id).toBe(3);
  expect(guessPerson('Bob', members)).toBeUndefined();
});
