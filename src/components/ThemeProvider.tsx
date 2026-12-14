// src/components/ThemeProvider.tsx
import React, { createContext, useEffect, useState, ReactNode } from 'react';

type Theme = 'light' | 'dark';

interface ThemeContextProps {
  theme: Theme;
  toggleTheme: () => void;
}

export const ThemeContext = createContext<ThemeContextProps>({
  theme: 'dark',
  toggleTheme: () => {},
});

const readInitialTheme = (): { theme: Theme; hasOverride: boolean } => {
  try {
    const saved = localStorage.getItem('theme');
    if (saved === 'light' || saved === 'dark') {
      return { theme: saved, hasOverride: true };
    }
  } catch {
    // Ignore storage restrictions
  }
  return { theme: 'dark', hasOverride: false };
};

export const ThemeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const initial = readInitialTheme();
  const [theme, setTheme] = useState<Theme>(initial.theme);
  const [hasOverride, setHasOverride] = useState<boolean>(initial.hasOverride);

  // Sync <html> class, <meta name="color-scheme">, and <meta name="theme-color">
  useEffect(() => {
    const root = window.document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }

    const csMeta = document.querySelector('meta[name="color-scheme"]');
    if (csMeta) {
      csMeta.setAttribute('content', hasOverride ? theme : 'dark light');
    }

    const tcMeta = document.querySelector('meta[name="theme-color"]');
    if (tcMeta) {
      tcMeta.setAttribute('content', theme === 'dark' ? '#060A1B' : '#2563EB');
    }
  }, [theme, hasOverride]);

  // Listen for cross-tab storage overrides
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key !== 'theme') return;
      if (e.newValue === 'light' || e.newValue === 'dark') {
        setHasOverride(true);
        setTheme(e.newValue);
      } else if (e.newValue === null) {
        setHasOverride(false);
        setTheme('dark');
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const toggleTheme = () => {
    const next: Theme = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    setHasOverride(true);
    try {
      localStorage.setItem('theme', next);
    } catch {
      // Ignore storage error
    }
  };

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};
