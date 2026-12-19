// Minimal POSIX path helpers (Linux and macOS).
import { convertFileSrc } from "@tauri-apps/api/core";

export function dirname(p: string): string {
  const i = p.lastIndexOf("/");
  if (i < 0) return "";
  return i === 0 ? "/" : p.slice(0, i);
}

export function basename(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}

export function stripExt(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(0, i) : name;
}

export function joinPath(base: string, rel: string): string {
  if (rel.startsWith("/")) return normalize(rel);
  return normalize((base.endsWith("/") ? base : base + "/") + rel);
}

function normalize(p: string): string {
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
}

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:)/i;

export function isExternal(src: string): boolean {
  return EXTERNAL.test(src) && !src.startsWith("file:");
}

/** Resolve an image reference from a document into a URL the webview can load. */
export function resolveImageSrc(src: string, docPath: string | null): string {
  src = src.trim();
  if (!src) return src;
  if (src.startsWith("<") && src.endsWith(">")) src = src.slice(1, -1);
  if (isExternal(src)) return src;
  let path = src;
  if (path.startsWith("file://")) path = path.slice(7);
  try {
    path = decodeURI(path);
  } catch {
    /* keep as written */
  }
  if (!path.startsWith("/")) {
    if (!docPath) return src;
    path = joinPath(dirname(docPath), path);
  }
  return convertFileSrc(path);
}

export function fileUrlToPath(uri: string): string | null {
  if (!uri.startsWith("file://")) return uri.startsWith("/") ? uri : null;
  try {
    return decodeURIComponent(uri.slice(7));
  } catch {
    return uri.slice(7);
  }
}

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
export const MARKDOWN_EXT = /\.(md|markdown|mdown|mkd|mdx|txt)$/i;
