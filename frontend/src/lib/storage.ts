export const LAST_GROUP_KEY = 'app:last-group';

export function readLastGroup(): number | null {
  try {
    const value = localStorage.getItem(LAST_GROUP_KEY);
    return value ? Number(value) : null;
  } catch {
    return null;
  }
}

export function writeLastGroup(id: number): void {
  try {
    localStorage.setItem(LAST_GROUP_KEY, String(id));
  } catch {
    // without storage the app simply starts in the first household
  }
}

export const TODAY_FILTER_KEY = 'app:today-filter';

/** What "Today" shows on this device: mine, all, or what is open to anyone. */
export function readTodayFilter(): 'mine' | 'all' | 'open' {
  try {
    const value = localStorage.getItem(TODAY_FILTER_KEY);
    return value === 'mine' || value === 'open' ? value : 'all';
  } catch {
    return 'all';
  }
}

export function writeTodayFilter(value: 'mine' | 'all' | 'open'): void {
  try {
    localStorage.setItem(TODAY_FILTER_KEY, value);
  } catch {
    // the choice lasts until the page is closed
  }
}

const QUICK_LIST_KEY = 'app:quick-list';

/** The list the quick entry on "Today" last added to, per household. */
export function readQuickList(groupId: number): number | null {
  try {
    const value = localStorage.getItem(`${QUICK_LIST_KEY}:${groupId}`);
    return value ? Number(value) : null;
  } catch {
    return null;
  }
}

export function writeQuickList(groupId: number, listId: number): void {
  try {
    localStorage.setItem(`${QUICK_LIST_KEY}:${groupId}`, String(listId));
  } catch {
    // the first list is offered again next time
  }
}
