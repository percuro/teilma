import { describe, expect, it } from 'vitest';
import { de } from '../i18n/de';
import { createFormat } from './format';
import { tell } from './history';
import type { AuditEntry } from './types';

const people: Record<number, string> = { 1: 'Ada', 2: 'Ben' };
const tools = { t: de, f: createFormat('de'), currency: 'EUR', name: (id: number) => people[id] ?? '?' };
const audit = (entity: string, action: string, diff: Record<string, unknown> | null = null, entity_id = 7) =>
  tell({ id: 1, entity, entity_id, action, diff, user_id: 1, created_at: '2026-12-01T10:00:00Z' } as AuditEntry, tools);
/** Numbers are written with spaces that do not break */
const plain = (text: string) => text.replace(/\s/g, ' ');

describe('tell', () => {
  it('names an expense and leads to it', () => {
    const told = audit('entry', 'create', { kind: 'expense', title: 'Pizza', total_cents: 1200, currency: 'EUR' });
    expect(told.what).toContain('Pizza');
    expect(told).toMatchObject({ entryId: 7, automatic: false, source: null, changes: [] });
  });

  it('names a payment by who paid whom', () => {
    const told = audit('entry', 'create', { kind: 'payment', title: '', from: 1, to: 2 });
    expect(told.what).toContain('Ada');
    expect(told.what).toContain('Ben');
  });

  it('says what entered it when nobody did', () => {
    expect(audit('entry', 'create', { kind: 'expense', title: 'Miete', recurring: true }).automatic).toBe(true);
    expect(audit('entry', 'create', { kind: 'expense', title: 'Markt', source: 'leistma' }).source).toBe('leistma');
  });

  it('writes an amount in the currency that stayed the same', () => {
    const { changes } = audit('entry', 'update', { kind: 'expense', title: 'Hotel', currency: 'CHF', before: { amount_cents: 10000 }, after: { amount_cents: 12000 } });
    expect(changes).toHaveLength(1);
    expect(plain(changes[0].from)).toMatch(/CHF 100,00|100,00 CHF/);
    expect(plain(changes[0].to)).toMatch(/CHF 120,00|120,00 CHF/);
  });

  it('writes each amount in its own currency when that changed too', () => {
    const { changes } = audit('entry', 'update', {
      kind: 'expense', title: 'Hotel', currency: 'CHF',
      before: { amount_cents: 10000, currency: 'EUR', total_cents: 10000 }, after: { amount_cents: 10000, currency: 'CHF', total_cents: 10600 },
    });
    const amount = changes.find((change) => change.label === de.history.fields.amount_cents)!;
    expect(plain(amount.from)).toMatch(/€/);
    expect(plain(amount.to)).toMatch(/CHF/);
  });

  it('says an amount only once when the group uses the same currency', () => {
    const { changes } = audit('entry', 'update', {
      kind: 'expense', title: 'Pizza', currency: 'EUR', before: { amount_cents: 1000, total_cents: 1000 }, after: { amount_cents: 1200, total_cents: 1200 },
    });
    expect(changes).toHaveLength(1);
  });

  it('names whose part changed and leaves out who has the same', () => {
    const { changes } = audit('entry', 'update', { kind: 'expense', title: 'Pizza', currency: 'EUR', before: { shares: { 1: 600, 2: 600 } }, after: { shares: { 1: 600, 2: 500, 3: 100 } } });
    expect(changes.map((change) => change.label)).toEqual([de.history.shareOf('Ben'), de.history.shareOf('?')]);
    expect(changes[1].from).toBe(de.history.nothing);
  });

  it('knows members, invitations and settings', () => {
    const say = de.history.group;
    expect(audit('member', 'create', { display_name: 'Cem', placeholder: false }).what).toBe(say.joined('Cem'));
    expect(audit('member', 'update', { role: null, active: false }, 2).what).toBe(say.left('Ben'));
    expect(audit('member', 'update', { role: 'admin', active: true }, 2).what).toBe(say.madeAdmin('Ben'));
    expect(audit('invite', 'create').what).toBe(say.invited);
    expect(audit('group', 'update', { name: 'Urlaub' }).what).toBe(say.renamed('Urlaub'));
    expect(audit('group', 'update', { simplify: false }).what).toBe(say.direct);
  });

  it('has words for something it does not know', () => {
    expect(audit('something', 'new').what).toBe(de.history.group.other);
  });
});
