// src/lib/referenceCache.ts

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

export interface TimedResource<T> {
  get: (loader: () => Promise<T>, options?: { force?: boolean; shouldCache?: (val: T) => boolean }) => Promise<T>;
  invalidate: () => void;
}

const invalidators = new Set<() => void>();

/**
 * Creates a deduplicated, TTL-bounded in-memory resource cache.
 * Concurrent callers share one in-flight request; failed/incomplete states
 * can opt out of caching via `shouldCache`.
 */
export function createTimedResource<T>(ttlMs: number): TimedResource<T> {
  let entry: CacheEntry<T> | null = null;
  let inFlight: Promise<T> | null = null;

  const invalidate = () => {
    entry = null;
  };
  invalidators.add(invalidate);

  const get: TimedResource<T>['get'] = async (loader, options = {}) => {
    const { force = false, shouldCache } = options;
    const now = Date.now();

    if (!force && entry && now < entry.expiresAt) {
      return entry.value;
    }

    if (!force && inFlight) {
      return inFlight;
    }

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
