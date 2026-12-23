import { useColorScheme } from 'react-native';

export interface Palette {
  background: string;
  /** Rows and cards. */
  surface: string;
  pressed: string;
  text: string;
  muted: string;
  /** Hairlines. Nothing depends on seeing them. */
  line: string;
  /** Outlines of fields and buttons. */
  control: string;
  link: string;
  brand: string;
  onBrand: string;
  danger: string;
  onDanger: string;
  warning: string;
  onWarning: string;
  error: string;
  onError: string;
}

/** The green is the website's (`emerald-700`). */
export const palettes: Record<'light' | 'dark', Palette> = {
  light: {
    background: '#ffffff',
    surface: '#f1f5f9',
    pressed: '#e2e8f0',
    text: '#0f172a',
    muted: '#334155',
    line: '#cbd5e1',
    control: '#64748b',
    link: '#047857',
    brand: '#047857',
    onBrand: '#ffffff',
    danger: '#b91c1c',
    onDanger: '#ffffff',
    warning: '#fde68a',
    onWarning: '#451a03',
    error: '#fee2e2',
    onError: '#7f1d1d',
  },
  dark: {
    background: '#020617',
    surface: '#0f172a',
    pressed: '#1e293b',
    text: '#f8fafc',
    muted: '#cbd5e1',
    line: '#334155',
    control: '#94a3b8',
    link: '#6ee7b7',
    brand: '#34d399',
    onBrand: '#022c22',
    danger: '#fca5a5',
    onDanger: '#450a0a',
    warning: '#fde68a',
    onWarning: '#451a03',
    error: '#450a0a',
    onError: '#fecaca',
  },
};

export const usePalette = (): Palette => palettes[useColorScheme() === 'dark' ? 'dark' : 'light'];

/** The smallest side of anything that can be pressed. */
export const TARGET = 48;
export const GAP = 16;
