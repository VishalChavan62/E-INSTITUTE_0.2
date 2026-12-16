// src/lib/referenceCache.ts

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

export interface TimedResource<T> {
  get: (
    loader: () => Promise<T>,
    options?: { force?: boolean; swr?: boolean; shouldCache?: (val: T) => boolean }
  ) => Promise<T>;
  invalidate: () => void;
}

const invalidators = new Set<() => void>();

/**
 * Creates a deduplicated, TTL-bounded in-memory resource cache with optional
 * stale-while-revalidate (SWR) background refresh after half-TTL.
 */
export function createTimedResource<T>(ttlMs: number): TimedResource<T> {
  let entry: CacheEntry<T> | null = null;
  let inFlight: Promise<T> | null = null;

  const invalidate = () => {
    entry = null;
  };
  invalidators.add(invalidate);

  const startLoad = (loader: () => Promise<T>, shouldCache?: (val: T) => boolean) => {
    const request = loader()
      .then((result) => {
        if (!shouldCache || shouldCache(result)) {
          entry = { value: result, expiresAt: Date.now() + ttlMs };
        }
        return result;
      })
      .finally(() => {
        if (inFlight === request) {
          inFlight = null;
        }
      });
    inFlight = request;
    return request;
  };

  const get: TimedResource<T>['get'] = async (loader, options = {}) => {
    const { force = false, swr = false, shouldCache } = options;
    const now = Date.now();

    if (!force && entry && now < entry.expiresAt) {
      if (swr && !inFlight && now >= entry.expiresAt - ttlMs / 2) {
        void startLoad(loader, shouldCache).catch(() => { });
      }
      return entry.value;
    }

    if (!force && inFlight) {
      return inFlight;
    }

    return startLoad(loader, shouldCache);
  };

  return { get, invalidate };
}

/**
 * Clears all registered reference caches (e.g., on sign-out or account switch).
 */
export function invalidateAllReferenceCaches(): void {
  for (const fn of invalidators) {
    fn();
  }
}
