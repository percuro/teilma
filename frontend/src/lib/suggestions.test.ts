import { describe, expect, it } from 'vitest';
import { de } from '../i18n/de';
import { en } from '../i18n/en';
import { DEFAULT_RULE, firstDue } from './recurrence';
import { startDays, suggestionBody, SUGGESTION_GROUPS, SUGGESTIONS } from './suggestions';

// Tuesday, 1 December 2026
const TODAY = '2026-12-01';
const pick = (...keys: string[]) => keys.map((key) => SUGGESTIONS.find((s) => s.key === key)!);

describe('suggestions', () => {
  it('each has a title in both languages, and each group has a name and something in it', () => {
    for (const suggestion of SUGGESTIONS) {
      expect(de.suggest.items[suggestion.key], suggestion.key).toBeTruthy();
      expect(en.suggest.items[suggestion.key], suggestion.key).toBeTruthy();
    }
    for (const group of SUGGESTION_GROUPS) {
      expect(de.suggest.groups[group]).toBeTruthy();
      expect(SUGGESTIONS.some((s) => s.group === group), group).toBe(true);
    }
  });

  it('each makes a rule that is first due on its start day', () => {
    for (const suggestion of SUGGESTIONS) {
      const body = suggestionBody(suggestion, 'x', 1, TODAY);
      const rule = { ...DEFAULT_RULE, ...body.rule };
      expect(firstDue(rule, body.anchor_on), suggestion.key).toBe(TODAY);
    }
  });

  it('spreads the start: daily today, weekly over the next days, rarer in a week', () => {
    expect(startDays(pick('dishwasher', 'bins', 'bathroom', 'fridge', 'vacuum', 'smoke'), TODAY)).toEqual([
      '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-08', '2026-12-04', '2026-12-08',
    ]);
  });

  it('starts over after six weekly tasks, never today', () => {
    const many = pick('bins', 'organic', 'glass', 'bathroom', 'towels', 'vacuum', 'mop');
    const days = startDays(many, TODAY);
    expect(days[6]).toBe(days[0]);
    expect(days).not.toContain(TODAY);
  });
});
