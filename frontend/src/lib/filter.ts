/**
 * What the list of expenses is narrowed down to, from the address of the page: always in the same order and
 * without anything else that stands there, so that the same filter is the same stored list. Empty: everything.
 */
export function filterOf(address: URLSearchParams): string {
  const filter = new URLSearchParams();
  for (const name of ['q', 'category', 'person']) {
    const value = address.get(name)?.trim();
    if (value) filter.set(name, value);
  }
  return filter.toString();
}
