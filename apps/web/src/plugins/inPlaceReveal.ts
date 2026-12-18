/**
 * A thread a plugin opened from its own list (`threads.open(ref, { reveal: false })`): the sidebar
 * shows it without scrolling the threads list to its row. Kept briefly, for the navigation it
 * belongs to; a later visit to the same thread reveals it as usual.
 */
const WINDOW_MS = 3_000;

let pending: { readonly key: string; readonly at: number } | null = null;

export function markInPlaceReveal(key: string, now = Date.now()): void {
  pending = { key, at: now };
}

export function isInPlaceReveal(key: string | null, now = Date.now()): boolean {
  return key !== null && pending !== null && pending.key === key && now - pending.at < WINDOW_MS;
}
