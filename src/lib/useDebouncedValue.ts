import { useEffect, useState } from 'react';

/**
 * Delays updating rapidly changing search/filter text to avoid O(N log N)
 * list filtering/sorting on every individual keystroke.
 */
export function useDebouncedValue<T>(value: T, delayMs = 180): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);

  return debounced;
}
