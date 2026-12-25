// YAML front matter: splitting it off, reading it, and showing it as a
// properties panel (in the editor and at the top of the reading view).
import yaml from "js-yaml";
import { createElement, Calendar, Hash, List, SquareCheck, Tag, TextAlignStart } from "lucide";
import { frontmatterEnd } from "../editor/syntax";
import { escapeHtml } from "./math";

export interface Frontmatter {
  /** Offset just past the closing fence. */
  end: number;
  yaml: string;
  data: Record<string, unknown>;
  error: string | null;
}

export function splitFrontmatter(text: string): Frontmatter | null {
  const end = frontmatterEnd(text);
  if (end < 0) return null;
  const start = text.indexOf("\n") + 1;
  const closeLine = text.lastIndexOf("\n", end - 1);
  const source = closeLine > start ? text.slice(start, closeLine) : "";
  try {
    const parsed = source.trim() ? yaml.load(source) : {};
    const data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    return { end, yaml: source, data, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { end, yaml: source, data: {}, error: msg };
  }
}

const TAG_KEYS = /^(tags?|keywords)$/i;

function tagList(value: unknown): string[] {
  const items: unknown[] = Array.isArray(value) ? value.flat() : typeof value === "string" ? value.split(/[,\s]+/) : [];
  return items
    .filter((t) => typeof t !== "object" || isDateLike(t)) // a list or map isn't a tag
    .map((t) => plain(t).trim().replace(/^#/, ""))
    .filter(Boolean);
}

/** Tags from the front matter's tags/tag/keywords field. */
export function frontmatterTags(data: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(data)) if (TAG_KEYS.test(k)) tagList(v).forEach((t) => out.add(t));
  return [...out];
}

/** #tags in the text (outside code), for tag suggestions. */
export function inlineTags(text: string): string[] {
  const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
  const out = new Set<string>();
  for (const m of prose.matchAll(/(?:^|[\s(])#([\p{L}_][\p{L}\p{N}_/-]*)/gu)) out.add(m[1]);
  return [...out];
}

/** Every tag a document uses. */
export function documentTags(text: string): string[] {
  const fm = splitFrontmatter(text);
  const body = fm ? text.slice(fm.end) : text;
  return [...new Set([...(fm ? frontmatterTags(fm.data) : []), ...inlineTags(body)])];
}

// ── Values as text ──────────────────────────────────────────────────────

function isDateLike(v: unknown): v is Date {
  return v instanceof Date && !Number.isNaN(v.getTime());
}

function formatDate(d: Date): string {
  const iso = d.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 16).replace("T", " ");
}

/** A nested value is cut off after about this many characters. */
const MAX_NESTED = 2000;

/**
 * A nested list or map as JSON. YAML aliases can put a value inside itself,
 * or repeat one so often that a few lines stand for gigabytes, so a value
 * inside itself shows as "…" and a long one is cut off.
 */
function nested(value: object): string {
  let out = "";
  const inside = new Set<object>();
  const write = (v: unknown) => {
    if (typeof v !== "object" || v === null || v instanceof Date) {
      out += JSON.stringify(v) ?? "null";
      return;
    }
    if (inside.has(v)) {
      out += "…";
      return;
    }
    inside.add(v);
    const list = Array.isArray(v);
    out += list ? "[" : "{";
    let first = true;
    for (const key of Object.keys(v)) {
      if (!first) out += ",";
      first = false;
      if (out.length > MAX_NESTED) break;
      if (!list) out += JSON.stringify(key) + ":";
      write((v as Record<string, unknown>)[key]);
    }
    out += list ? "]" : "}";
    inside.delete(v);
  };
  write(value);
  return out.length > MAX_NESTED ? out.slice(0, MAX_NESTED) + "…" : out;
}

function plain(v: unknown): string {
  if (isDateLike(v)) return formatDate(v);
  return typeof v === "object" && v !== null ? nested(v) : String(v ?? "");
}

// ── Rendering ───────────────────────────────────────────────────────────

type IconNode = Parameters<typeof createElement>[0];
const iconCache = new Map<IconNode, string>();
function svg(node: IconNode): string {
  let html = iconCache.get(node);
  if (!html) {
    const el = createElement(node, { width: 14, height: 14, "stroke-width": 2.25 });
    el.setAttribute("aria-hidden", "true");
    html = el.outerHTML;
    iconCache.set(node, html);
  }
  return html;
}

function scalar(v: unknown): string {
  if (v === null || v === undefined || v === "") return `<span class="property-empty">Empty</span>`;
  if (typeof v === "boolean") return `<span class="property-check${v ? " checked" : ""}" aria-label="${v}"></span>`;
  const s = plain(v);
  if (/^https?:\/\/\S+$/.test(s)) return `<a href="${escapeHtml(s)}">${escapeHtml(s)}</a>`;
  return escapeHtml(s);
}

function row(key: string, value: unknown): string {
  let icon: IconNode = TextAlignStart;
  let html: string;
  if (TAG_KEYS.test(key)) {
    icon = Tag;
    const tags = tagList(value);
    html = tags.length ? tags.map((t) => `<span class="tag-pill">${escapeHtml(t)}</span>`).join("") : scalar(null);
  } else if (Array.isArray(value)) {
    icon = List;
    html = value.length ? value.map((v) => `<span class="list-pill">${scalar(v)}</span>`).join("") : scalar(null);
  } else {
    if (typeof value === "boolean") icon = SquareCheck;
    else if (typeof value === "number") icon = Hash;
    else if (isDateLike(value)) icon = Calendar;
    html = scalar(value);
  }
  return (
    `<div class="property"><span class="property-key">${svg(icon)}<span>${escapeHtml(key)}</span></span>` +
    `<span class="property-value">${html}</span></div>`
  );
}

/** The properties panel. `compact` (reading view) shows tags as a single row of pills. */
export function renderProperties(fm: Frontmatter, opts: { compact?: boolean } = {}): string {
  if (fm.error) {
    return `<div class="properties properties-error"><div class="property-error">Front matter isn't valid YAML: ${escapeHtml(fm.error)}</div></div>`;
  }
  const entries = Object.entries(fm.data);
  if (opts.compact) {
    const tags = frontmatterTags(fm.data);
    const rest = entries.filter(([k]) => !TAG_KEYS.test(k));
    if (!tags.length && !rest.length) return "";
    const tagRow = tags.length ? `<div class="properties-tags">${tags.map((t) => `<span class="tag-pill">${escapeHtml(t)}</span>`).join("")}</div>` : "";
    return `<div class="properties properties-compact">${rest.map(([k, v]) => row(k, v)).join("")}${tagRow}</div>`;
  }
  const body = entries.length ? entries.map(([k, v]) => row(k, v)).join("") : `<div class="property-empty properties-none">No properties</div>`;
  return `<div class="properties"><div class="properties-title">Properties</div>${body}</div>`;
}
