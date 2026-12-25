/** Small conveniences kept in this browser, such as the page last read. Losing them loses nothing of value. */
export function recall(key: string): string | null {
  try {
    return localStorage.getItem(`wl:${key}`);
  } catch {
    return null;
  }
}

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(`wl:${key}`, value);
  } catch {
    // Storage is full or blocked; the page works without it.
  }
}
