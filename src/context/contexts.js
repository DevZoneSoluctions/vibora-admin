import { createContext } from 'react';

export const AuthContext = createContext(null);
export const UsersContext = createContext(null);
export const ThemeContext = createContext({
  theme: 'dark',
  toggleTheme: () => {},
  isDark: true,
});
