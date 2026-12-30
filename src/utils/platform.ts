export const isMac =
  typeof window !== 'undefined' &&
  (window.desktopBridge?.platform === 'darwin' ||
    (typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform)));

export const MOD_KEY = isMac ? '⌘' : 'Ctrl';
export const SHIFT_KEY = isMac ? '⇧' : 'Shift';

export function modCombo(key: string): string {
  return isMac ? `⌘${key}` : `Ctrl+${key}`;
}

export function modShiftCombo(key: string): string {
  return isMac ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;
}
