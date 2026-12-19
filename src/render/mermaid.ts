// Mermaid is large, so it's loaded on first use. Renders are serialized
// because mermaid keeps global state while rendering.
import type { Mermaid } from "mermaid";
import { LruMap } from "../app/lru";

let mermaidPromise: Promise<Mermaid> | null = null;
let configuredTheme: string | null = null;
let queue: Promise<unknown> = Promise.resolve();
let counter = 0;
const cache = new LruMap<string, string>(300);

function load(): Promise<Mermaid> {
  mermaidPromise ??= import("mermaid").then((m) => m.default);
  return mermaidPromise;
}

export type MermaidTheme = "dark" | "default";

const FONT = '"Inter Variable", "Inter", system-ui, sans-serif';

// Colours tuned to the app's palette (base theme + variables).
const THEME_VARS: Record<MermaidTheme, Record<string, string | boolean>> = {
  dark: {
    darkMode: true,
    background: "#222226",
    fontFamily: FONT,
    fontSize: "14px",
    primaryColor: "#1f2b3b",
    primaryBorderColor: "#4a8fe0",
    primaryTextColor: "#e8e8e8",
    secondaryColor: "#21323a",
    secondaryBorderColor: "#4f8798",
    secondaryTextColor: "#e8e8e8",
    tertiaryColor: "#2e2e32",
    tertiaryBorderColor: "#565656",
    tertiaryTextColor: "#dadada",
    lineColor: "#8f8f8f",
    textColor: "#dadada",
    edgeLabelBackground: "#222226",
    clusterBkg: "#28282c",
    clusterBorder: "#474747",
    titleColor: "#ececec",
    noteBkgColor: "#3a3424",
    noteTextColor: "#e8e8e8",
    noteBorderColor: "#8c7b45",
    actorBkg: "#1f2b3b",
    actorBorder: "#4a8fe0",
    actorTextColor: "#e8e8e8",
    signalColor: "#bdbdbd",
    signalTextColor: "#dadada",
  },
  default: {
    darkMode: false,
    background: "#ffffff",
    fontFamily: FONT,
    fontSize: "14px",
    primaryColor: "#e8f1fc",
    primaryBorderColor: "#5a9ae6",
    primaryTextColor: "#1d1d1f",
    secondaryColor: "#eaf5f8",
    secondaryBorderColor: "#5fa3b8",
    secondaryTextColor: "#1d1d1f",
    tertiaryColor: "#f6f6f6",
    tertiaryBorderColor: "#c8c8c8",
    tertiaryTextColor: "#2e2e2e",
    lineColor: "#6f6f6f",
    textColor: "#2e2e2e",
    edgeLabelBackground: "#ffffff",
    clusterBkg: "#fafafa",
    clusterBorder: "#d6d6d6",
    titleColor: "#111111",
    noteBkgColor: "#fff7d6",
    noteTextColor: "#1d1d1f",
    noteBorderColor: "#d9bf55",
    actorBkg: "#e8f1fc",
    actorBorder: "#5a9ae6",
    actorTextColor: "#1d1d1f",
    signalColor: "#444444",
    signalTextColor: "#2e2e2e",
  },
};

export function cachedMermaid(src: string, theme: MermaidTheme): string | undefined {
  return cache.get(theme + "\u0000" + src);
}

/** Render a diagram to an SVG string. Rejects with a readable message. */
export function renderMermaid(src: string, theme: MermaidTheme): Promise<string> {
  const key = theme + "\u0000" + src;
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);

  const job = queue.then(async () => {
    const mermaid = await load();
    if (configuredTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        theme: "base",
        themeVariables: THEME_VARS[theme],
        securityLevel: "strict",
        fontFamily: FONT,
        flowchart: { htmlLabels: true },
      });
      configuredTheme = theme;
    }
    const id = `mdw-mermaid-${++counter}`;
    try {
      const { svg } = await mermaid.render(id, src);
      cache.set(key, svg);
      return svg;
    } catch (err) {
      // mermaid leaves its error graphic in the body on failure
      document.getElementById(id)?.remove();
      document.getElementById("d" + id)?.remove();
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(msg.split("\n").slice(0, 4).join("\n"));
    }
  });
  queue = job.catch(() => undefined);
  return job;
}
