// Fonts and accent colour: turning settings into CSS custom properties.
import { invoke } from "@tauri-apps/api/core";
import type { AccentChoice, FontSettings, Palette } from "./settings";

// ── Fonts ───────────────────────────────────────────────────────────────

/** Fonts that ship with the app (via @fontsource), always available. */
export const BUNDLED_FONTS = [
  { name: "Source Serif 4 Variable", label: "Source Serif 4", kind: "serif" },
  { name: "Inter Variable", label: "Inter", kind: "sans" },
  { name: "JetBrains Mono Variable", label: "JetBrains Mono", kind: "mono" },
] as const;

const FALLBACK: Record<keyof FontSettings, string> = {
  body: 'Georgia, "Noto Serif", serif',
  heading: "system-ui, sans-serif",
  mono: 'ui-monospace, "Cascadia Code", monospace',
};

export function fontLabel(name: string): string {
  return BUNDLED_FONTS.find((f) => f.name === name)?.label ?? name;
}

/** A CSS font-family list with the chosen family first. */
export function fontStack(name: string, slot: keyof FontSettings): string {
  const clean = name.replace(/["\\;{}]/g, "").trim();
  return clean ? `"${clean}", ${FALLBACK[slot]}` : FALLBACK[slot];
}

export function applyFonts(root: HTMLElement, fonts: FontSettings) {
  root.style.setProperty("--font-text", fontStack(fonts.body, "body"));
  root.style.setProperty("--font-heading", fontStack(fonts.heading, "heading"));
  root.style.setProperty("--font-mono", fontStack(fonts.mono, "mono"));
}

export interface SystemFont {
  name: string;
  mono: boolean;
}

let systemFonts: Promise<SystemFont[]> | null = null;

/** Installed font families (empty where fontconfig isn't available). */
export function listSystemFonts(): Promise<SystemFont[]> {
  systemFonts ??= invoke<SystemFont[]>("list_fonts").catch(() => []);
  return systemFonts;
}

// ── Accent colour ───────────────────────────────────────────────────────

export type AccentName = Exclude<AccentChoice, "system">;

/** Each accent in GNOME's palette (libadwaita) and in macOS's (System
 *  Settings → Appearance; macOS has no teal, so that one is Apple's teal). */
export const ACCENTS: Record<AccentName, { label: string; color: string; mac: string; macLabel?: string }> = {
  blue: { label: "Blue", color: "#3584e4", mac: "#007aff" },
  teal: { label: "Teal", color: "#2190a4", mac: "#30b0c7" },
  green: { label: "Green", color: "#3a944a", mac: "#62ba46" },
  yellow: { label: "Yellow", color: "#c88800", mac: "#fcb827" },
  orange: { label: "Orange", color: "#ed5b00", mac: "#f7821b" },
  red: { label: "Red", color: "#e62d42", mac: "#e0383e" },
  pink: { label: "Pink", color: "#d56199", mac: "#f74f9e" },
  purple: { label: "Purple", color: "#9141ac", mac: "#953d96" },
  slate: { label: "Slate", color: "#6f8396", mac: "#8c8c8c", macLabel: "Graphite" },
};

/** An accent's colour and name in the given palette. */
export function accentIn(name: AccentName, palette: Palette): { label: string; color: string } {
  const a = ACCENTS[name];
  return palette === "macos" ? { label: a.macLabel ?? a.label, color: a.mac } : a;
}

let systemAccent: Promise<string | null> | null = null;

/** The desktop's accent name, looked up once per launch. */
export function getSystemAccent(): Promise<string | null> {
  systemAccent ??= invoke<string | null>("system_accent").catch(() => null);
  return systemAccent;
}

export async function accentColor(choice: AccentChoice, palette: Palette): Promise<string> {
  let name = choice as AccentName;
  if (choice === "system") {
    const sys = (await getSystemAccent()) as AccentName | null;
    name = sys && sys in ACCENTS ? sys : "blue";
  }
  return accentIn(name, palette).color;
}

/** The other accent tokens (links, selection…) are derived from this in CSS. */
export async function applyAccent(root: HTMLElement, choice: AccentChoice, palette: Palette) {
  root.style.setProperty("--accent-base", await accentColor(choice, palette));
}
