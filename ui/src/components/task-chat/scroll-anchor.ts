/** Keep a reading position by logical row identity, not total scroll height. */
export interface ThreadScrollAnchor {
  id: string;
  top: number;
}

export function readThreadScrollAnchor(root: Element, viewportTop: number, viewportBottom: number): ThreadScrollAnchor | null {
  for (const row of root.querySelectorAll<HTMLElement>("[data-thread-anchor]")) {
    const rect = row.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > viewportTop && rect.top < viewportBottom) {
      return { id: row.dataset.threadAnchor!, top: rect.top - viewportTop };
    }
  }
  return null;
}

function findAnchorRow(root: Element, id: string): HTMLElement | null {
  // IDs are opaque and need not be safe CSS selectors.
  for (const row of root.querySelectorAll<HTMLElement>("[data-thread-anchor]")) {
    if (row.dataset.threadAnchor === id) return row;
  }
  return null;
}

export function threadScrollAnchorDelta(root: Element, anchor: ThreadScrollAnchor | null, viewportTop: number): number {
  const row = anchor ? findAnchorRow(root, anchor.id) : null;
  return row ? row.getBoundingClientRect().top - viewportTop - anchor!.top : 0;
}

/** Layout movement of the anchor row since it was read, excluding `scrolledSinceRead`. */
export function threadScrollAnchorShift(
  root: Element,
  anchor: ThreadScrollAnchor | null,
  viewportTop: number,
  scrolledSinceRead: number,
): number {
  const row = anchor ? findAnchorRow(root, anchor.id) : null;
  return row ? row.getBoundingClientRect().top - viewportTop - anchor!.top + scrolledSinceRead : 0;
}
