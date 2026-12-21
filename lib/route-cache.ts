type Entry<T> = { at: number; data: T };

const store = new Map<string, Entry<unknown>>();

export interface CachedResult<T> {
  data: T;
  stale: boolean;
  entry: Entry<T> | null;
}

export async function cachedResponse<T>(
  key: string,
  maxAgeMs: number,
  force: boolean,
  load: () => Promise<T>,
  schedule: (task: () => Promise<void>) => void,
): Promise<T> {
  const existing = store.get(key) as Entry<T> | undefined;
  if (!force && existing) {
    if (Date.now() - existing.at >= maxAgeMs) {
      schedule(async () => {
        try {
          const data = await load();
          store.set(key, { at: Date.now(), data });
        } catch {
          // Keep serving the last good snapshot when the background refresh fails.
        }
      });
    }
    return existing.data;
  }
  try {
    const data = await load();
    store.set(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    if (existing) return existing.data;
    throw e;
  }
}

export function resetRouteCache(): void {
  store.clear();
}
