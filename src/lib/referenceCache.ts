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
 * Registers an external cache clear hook invoked on sign-out or account switch.
 */
export function registerReferenceCacheInvalidator(fn: () => void): void {
  invalidators.add(fn);
}

export interface UserScopedResource<T> {
  get: (
    userKey: string,
    loader: () => Promise<T>,
    options?: { force?: boolean; swr?: boolean; shouldCache?: (val: T) => boolean }
  ) => Promise<T>;
  invalidate: (userKey?: string) => void;
}

/**
 * User-keyed, TTL-bounded, in-flight-deduplicated in-memory cache.
 * Always cleared on sign-out or account switch via invalidateAllReferenceCaches().
 */
export function createUserScopedResource<T>(
  ttlMs: number,
  maxEntries = 20
): UserScopedResource<T> {
  const entries = new Map<string, CacheEntry<T>>();
  const inFlightMap = new Map<string, Promise<T>>();

  const invalidate = (userKey?: string) => {
    if (userKey !== undefined) {
      entries.delete(userKey);
      inFlightMap.delete(userKey);
    } else {
      entries.clear();
      inFlightMap.clear();
    }
  };
  invalidators.add(() => invalidate());

  const startLoad = (
    userKey: string,
    loader: () => Promise<T>,
    shouldCache?: (val: T) => boolean
  ) => {
    const request = loader()
      .then((result) => {
        if (!shouldCache || shouldCache(result)) {
          if (entries.size >= maxEntries && !entries.has(userKey)) {
            const oldestKey = entries.keys().next().value;
            if (oldestKey !== undefined) entries.delete(oldestKey);
          }
          entries.set(userKey, { value: result, expiresAt: Date.now() + ttlMs });
        }
        return result;
      })
      .finally(() => {
        if (inFlightMap.get(userKey) === request) {
          inFlightMap.delete(userKey);
        }
      });
    inFlightMap.set(userKey, request);
    return request;
  };

  const get: UserScopedResource<T>['get'] = async (userKey, loader, options = {}) => {
    const { force = false, swr = false, shouldCache } = options;
    const now = Date.now();
    const cached = entries.get(userKey);

    if (!force && cached && now < cached.expiresAt) {
      if (swr && !inFlightMap.has(userKey) && now >= cached.expiresAt - ttlMs / 2) {
        void startLoad(userKey, loader, shouldCache).catch(() => { });
      }
      return cached.value;
    }

    const pending = inFlightMap.get(userKey);
    if (!force && pending) {
      return pending;
    }

    return startLoad(userKey, loader, shouldCache);
  };

  return { get, invalidate };
}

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
