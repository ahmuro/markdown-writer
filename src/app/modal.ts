import { isMac } from "./platform";
import type { MarginPreset, Paper, PdfSettings } from "./settings";

function backdrop(): HTMLElement {
  const el = document.createElement("div");
  el.className = "modal-backdrop";
  document.body.appendChild(el);
  return el;
}

interface ButtonSpec<T> {
  label: string;
  value: T;
  kind?: "primary" | "danger";
}

/** Generic modal; resolves with the chosen button value (or `cancel` on Escape). */
function modal<T>(title: string, body: string | HTMLElement, buttons: ButtonSpec<T>[], cancel: T): Promise<T> {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement as HTMLElement | null;
    const bg = backdrop();
    const box = document.createElement("div");
    box.className = "modal";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    const h = document.createElement("h2");
    h.textContent = title;
    box.appendChild(h);
    if (typeof body === "string") {
      const p = document.createElement("p");
      p.textContent = body;
      box.appendChild(p);
    } else {
      box.appendChild(body);
    }
    const row = document.createElement("div");
    row.className = "modal-buttons";
    const done = (v: T) => {
      document.removeEventListener("keydown", onKey, true);
      bg.remove();
      prevFocus?.focus();
      resolve(v);
    };
    let primary: HTMLButtonElement | null = null;
    for (const b of buttons) {
      const btn = document.createElement("button");
      btn.className = "btn" + (b.kind === "primary" ? " btn-primary" : b.kind === "danger" ? " btn-danger" : "");
      btn.textContent = b.label;
      btn.addEventListener("click", () => done(b.value));
      row.appendChild(btn);
      if (b.kind === "primary") primary = btn;
    }
    box.appendChild(row);
    bg.appendChild(box);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        done(cancel);
      } else if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "SELECT" && (e.target as HTMLElement).tagName !== "BUTTON") {
        e.preventDefault();
        primary?.click();
      }
    };
    document.addEventListener("keydown", onKey, true);
    bg.addEventListener("mousedown", (e) => {
      if (e.target === bg) done(cancel);
    });
    (primary ?? row.querySelector("button"))?.focus();
  });
}

export type SaveChoice = "save" | "discard" | "cancel";

export function confirmSave(name: string): Promise<SaveChoice> {
  return modal<SaveChoice>(
    `Save changes to “${name}”?`,
    "Your changes will be lost if you don't save them.",
    [
      { label: "Don't save", value: "discard", kind: "danger" },
      { label: "Cancel", value: "cancel" },
      { label: "Save", value: "save", kind: "primary" },
    ],
    "cancel",
  );
}

export function confirm(title: string, message: string, ok: string): Promise<boolean> {
  return modal<boolean>(title, message, [
    { label: "Cancel", value: false },
    { label: ok, value: true, kind: "primary" },
  ], false);
}

function select<T extends string>(label: string, value: T, options: [T, string][]): { row: HTMLElement; get: () => T } {
  const row = document.createElement("div");
  row.className = "form-row";
  const l = document.createElement("label");
  l.textContent = label;
  const s = document.createElement("select");
  for (const [v, text] of options) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = text;
    o.selected = v === value;
    s.appendChild(o);
  }
  row.append(l, s);
  return { row, get: () => s.value as T };
}

function checkbox(label: string, value: boolean): { row: HTMLElement; get: () => boolean } {
  const row = document.createElement("label");
  row.className = "form-row form-check";
  const text = document.createElement("span");
  text.textContent = label;
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = value;
  row.append(text, box);
  return { row, get: () => box.checked };
}

/** Asks before replacing a file the save dialog didn't check (the extension
 *  was added after it closed). */
export function confirmReplace(name: string): Promise<boolean> {
  return modal(
    `Replace “${name}”?`,
    "A file with this name already exists. Replacing it will overwrite its contents.",
    [
      { label: "Cancel", value: false },
      { label: "Replace", value: true, kind: "danger" },
    ],
    false,
  );
}

export async function pdfOptionsDialog(current: PdfSettings): Promise<PdfSettings | null> {
  const body = document.createElement("div");
  const paper = select<Paper>("Paper size", current.paper, [
    ["iso_a4", "A4"],
    ["na_letter", "US Letter"],
    ["na_legal", "US Legal"],
    ["iso_a5", "A5"],
    ["iso_a3", "A3"],
  ]);
  const orient = select<"portrait" | "landscape">("Orientation", current.landscape ? "landscape" : "portrait", [
    ["portrait", "Portrait"],
    ["landscape", "Landscape"],
  ]);
  const margin = select<MarginPreset>("Margins", current.margin, [
    ["narrow", "Narrow"],
    ["normal", "Normal"],
    ["wide", "Wide"],
  ]);
  const numbers = checkbox("Page numbers", current.pageNumbers);
  body.append(paper.row, orient.row, margin.row);
  // macOS prints through the print panel, which can't add them.
  if (!isMac) body.append(numbers.row);
  const ok = await modal<boolean>("Export to PDF", body, [
    { label: "Cancel", value: false },
    { label: "Export…", value: true, kind: "primary" },
  ], false);
  if (!ok) return null;
  return {
    paper: paper.get(),
    landscape: orient.get() === "landscape",
    margin: margin.get(),
    pageNumbers: isMac ? current.pageNumbers : numbers.get(),
  };
}

// ── Toasts ──────────────────────────────────────────────────────────────

interface ToastOptions {
  kind?: "info" | "error";
  action?: { label: string; run: () => void };
  timeout?: number;
}

export function toast(message: string, opts: ToastOptions = {}) {
  let host = document.getElementById("toasts");
  if (!host) {
    host = document.createElement("div");
    host.id = "toasts";
    document.body.appendChild(host);
  }
  const el = document.createElement("div");
  el.className = "toast" + (opts.kind === "error" ? " error" : "");
  el.setAttribute("role", opts.kind === "error" ? "alert" : "status");
  const text = document.createElement("span");
  text.textContent = message;
  el.appendChild(text);
  if (opts.action) {
    const btn = document.createElement("button");
    btn.className = "toast-action";
    btn.textContent = opts.action.label;
    btn.addEventListener("click", () => {
      opts.action!.run();
      el.remove();
    });
    el.appendChild(btn);
  }
  host.appendChild(el);
  setTimeout(() => el.remove(), opts.timeout ?? (opts.kind === "error" ? 7000 : 3500));
}

export function showError(err: unknown) {
  const msg = typeof err === "string" ? err : err instanceof Error ? err.message : JSON.stringify(err);
  toast(msg, { kind: "error" });
}
