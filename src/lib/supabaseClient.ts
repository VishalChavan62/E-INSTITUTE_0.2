import { createClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

const isSafeSupabaseEndpoint = (url: string): boolean => {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
    );
  } catch {
    return false;
  }
};

export const isSupabaseConfigured = Boolean(
  isSafeSupabaseEndpoint(supabaseUrl) && supabaseAnonKey.length > 20
);

const ephemeralMemoryStorage = {
  getItem: (_key: string) => null,
  setItem: (_key: string, _value: string) => {},
  removeItem: (_key: string) => {},
};

/**
 * Isolated non-persisted Auth client used only for provisioning fallback signUp() calls
 * so the active HOD/Admin browser session and AuthContext are never swapped or logged out.
 */
export const createEphemeralAuthClient = () =>
  createClient(
    isSafeSupabaseEndpoint(supabaseUrl) ? supabaseUrl : 'https://placeholder.supabase.co',
    supabaseAnonKey || 'placeholder-anon-key',
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: 'ei_ephemeral_auth_client',
        storage: ephemeralMemoryStorage,
      },
    }
  );

export const supabase = createClient(
  isSafeSupabaseEndpoint(supabaseUrl) ? supabaseUrl : 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-anon-key',
  {
    auth: {
      flowType: 'pkce',
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
    },
  }
);
