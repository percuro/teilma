/**
 * Chores most households have, to start a list without typing each one: what, and how often
 * it usually comes. The titles are interface texts (i18n, ``suggest.items``); once taken over
 * they are ordinary tasks, to be changed like any other.
 */
import { addDays } from './dates';
import type { Base, Freq } from './recurrence';

export const SUGGESTION_GROUPS = ['kitchen', 'bath', 'rooms', 'laundry', 'other'] as const;
export type SuggestionGroup = (typeof SUGGESTION_GROUPS)[number];

export interface Suggestion {
  key: SuggestionKey;
  group: SuggestionGroup;
  freq: Exclude<Freq, 'once'>;
  interval: number;
  base: Base;
}

const every = (group: SuggestionGroup, freq: Suggestion['freq'], interval = 1, base: Base = 'fixed') => ({ group, freq, interval, base });

const ITEMS = {
  dishwasher: every('kitchen', 'day'),
  bins: every('kitchen', 'week'),
  organic: every('kitchen', 'week'),
  glass: every('kitchen', 'week', 2, 'floating'),
  fridge: every('kitchen', 'month', 1, 'floating'),
  oven: every('kitchen', 'month', 3, 'floating'),
  bathroom: every('bath', 'week'),
  towels: every('bath', 'week'),
  drain: every('bath', 'month', 1, 'floating'),
  vacuum: every('rooms', 'week'),
  mop: every('rooms', 'week', 2),
  dust: every('rooms', 'week', 2),
  plants: every('rooms', 'week'),
  windows: every('rooms', 'month', 3, 'floating'),
  laundry: every('laundry', 'week'),
  bedding: every('laundry', 'week', 2),
  filter: every('other', 'month', 3, 'floating'),
  smoke: every('other', 'year'),
} as const;

export type SuggestionKey = keyof typeof ITEMS;

export const SUGGESTIONS: Suggestion[] = (Object.keys(ITEMS) as SuggestionKey[]).map((key) => ({ key, ...ITEMS[key] }));

/**
 * The day each chosen task starts, so that a dozen new tasks are not all due at once: daily
 * ones start today, weekly ones are spread over the next six days in the order chosen, and
 * what comes once a month or less starts in a week.
 */
export function startDays(chosen: Suggestion[], today: string): string[] {
  let weekly = 0;
  return chosen.map((suggestion) => {
    if (suggestion.freq === 'day') return today;
    if (suggestion.freq === 'week') return addDays(today, 1 + (weekly++ % 6));
    return addDays(today, 7);
  });
}

/** The body of POST /tasks for a suggestion: a task for anyone, repeating from its start day. */
export function suggestionBody(suggestion: Suggestion, title: string, listId: number, start: string) {
  return {
    list_id: listId,
    title,
    rule: { freq: suggestion.freq, interval: suggestion.interval, base: suggestion.base },
    anchor_on: start,
  };
}
