/** Display name of a category: its custom name, else its translated default key. */
export function categoryLabel(c: { name: string | null; defaultKey: string | null }, names: Record<string, string>): string {
  return c.name ?? (c.defaultKey ? (names[c.defaultKey] ?? c.defaultKey) : "—");
}
