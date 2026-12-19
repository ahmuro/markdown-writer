// The few places where macOS differs: shortcuts use ⌘ (Ctrl is for
// text navigation and Ctrl+click is a right-click), and the window has
// macOS's own buttons.

/** The macOS build. WKWebView reports "MacIntel", also on Apple Silicon. */
export const isMac = /^Mac/i.test(navigator.platform);

/** The shortcut modifier: ⌘ on macOS, Ctrl elsewhere. */
export function hasMod(e: KeyboardEvent | MouseEvent): boolean {
  return isMac ? e.metaKey : e.ctrlKey || e.metaKey;
}

const MAC_KEYS: Record<string, string> = { Ctrl: "⌘", Shift: "⇧", Alt: "⌥", Click: "Click" };

/** A shortcut as shown in menus and tooltips: "Ctrl+Shift+S" stays as is,
 * and becomes "⇧⌘S" on macOS. */
export function shortcutLabel(shortcut: string): string {
  if (!isMac || !shortcut) return shortcut;
  const parts = shortcut.split(/\+(?!$)/);
  const key = parts.pop()!;
  const mods = parts.map((m) => MAC_KEYS[m] ?? m);
  // macOS orders modifiers ⌥ ⇧ ⌘.
  const order = ["⌥", "⇧", "⌘"];
  mods.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return key === "Click" ? `${mods.join("")}-click` : mods.join("") + key;
}
