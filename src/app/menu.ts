// Popup menus with nested submenus and keyboard navigation. Menus never take
// focus from the editor, so formatting commands act on the live selection.
import { icon, type IconName } from "./icons";
import { shortcutLabel } from "./platform";

export interface MenuItem {
  label: string;
  icon?: IconName;
  shortcut?: string;
  /** Muted text on the right that gives way to the label (a file's folder). */
  detail?: string;
  action?: () => void;
  submenu?: MenuEntry[];
  /** One choice out of several (theme…): an accent check mark on the right. */
  checked?: boolean;
  /** An on/off option: a small switch on the right shows its state. */
  toggle?: boolean;
  disabled?: boolean;
  danger?: boolean;
}
/** `note`: a short muted paragraph, e.g. a grammar explanation. */
export type MenuEntry = MenuItem | "separator" | { header: string } | { note: string };

interface OpenMenu {
  el: HTMLElement;
  items: { entry: MenuItem; el: HTMLElement }[];
  active: number;
  parent: OpenMenu | null;
  child: OpenMenu | null;
}

let root: OpenMenu | null = null;
let hoverTimer = 0;
let onCloseCb: (() => void) | null = null;

export function isMenuOpen() {
  return root !== null;
}

export function closeMenus() {
  if (!root) return;
  let m: OpenMenu | null = root;
  while (m) {
    m.el.remove();
    m = m.child;
  }
  root = null;
  document.removeEventListener("mousedown", onDocMouseDown, true);
  document.removeEventListener("keydown", onKeyDown, true);
  window.removeEventListener("blur", closeMenus);
  window.removeEventListener("resize", closeMenus);
  const cb = onCloseCb;
  onCloseCb = null;
  cb?.();
}

export interface ShowMenuOptions {
  /** Align below this element instead of at the point. */
  anchor?: HTMLElement;
  align?: "left" | "right";
  /** Open above the anchor (for controls at the bottom of the window). */
  above?: boolean;
  onClose?: () => void;
}

export function showMenu(entries: MenuEntry[], x: number, y: number, opts: ShowMenuOptions = {}) {
  closeMenus();
  onCloseCb = opts.onClose ?? null;
  const menu = build(entries, null);
  document.body.appendChild(menu.el);
  if (opts.anchor) {
    const r = opts.anchor.getBoundingClientRect();
    x = opts.align === "right" ? r.right - menu.el.offsetWidth : r.left;
    y = opts.above ? r.top - menu.el.offsetHeight - 6 : r.bottom + 4;
  }
  place(menu.el, x, y);
  root = menu;
  document.addEventListener("mousedown", onDocMouseDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("blur", closeMenus);
  window.addEventListener("resize", closeMenus);
}

function place(el: HTMLElement, x: number, y: number, flipFrom?: DOMRect) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (x + w > vw - 8) x = flipFrom ? flipFrom.left - w + 4 : vw - w - 8;
  if (y + h > vh - 8) y = Math.max(8, vh - h - 8);
  el.style.left = `${Math.max(8, x)}px`;
  el.style.top = `${Math.max(8, y)}px`;
}

function build(entries: MenuEntry[], parent: OpenMenu | null): OpenMenu {
  const el = document.createElement("div");
  el.className = "menu";
  el.setAttribute("role", "menu");
  el.addEventListener("mousedown", (e) => e.preventDefault()); // keep editor focus
  el.addEventListener("contextmenu", (e) => e.preventDefault());
  const menu: OpenMenu = { el, items: [], active: -1, parent, child: null };

  // drop leading/trailing/duplicate separators
  const clean: MenuEntry[] = [];
  for (const e of entries) {
    if (e === "separator" && (clean.length === 0 || clean[clean.length - 1] === "separator")) continue;
    clean.push(e);
  }
  while (clean[clean.length - 1] === "separator") clean.pop();
  // Menus without any icons (recent files…) skip the icon column.
  const icons = clean.some((e) => typeof e === "object" && "label" in e && e.icon);

  for (const entry of clean) {
    if (entry === "separator") {
      const sep = document.createElement("div");
      sep.className = "menu-separator";
      el.appendChild(sep);
      continue;
    }
    if ("header" in entry) {
      const h = document.createElement("div");
      h.className = "menu-header";
      h.textContent = entry.header;
      el.appendChild(h);
      continue;
    }
    if ("note" in entry) {
      const n = document.createElement("div");
      n.className = "menu-note";
      n.textContent = entry.note;
      el.appendChild(n);
      continue;
    }
    const item = document.createElement("div");
    item.className = "menu-item";
    item.setAttribute("role", entry.toggle ? "menuitemcheckbox" : entry.checked !== undefined ? "menuitemradio" : "menuitem");
    if (entry.toggle || entry.checked !== undefined) item.setAttribute("aria-checked", String(!!entry.checked));
    if (entry.disabled) item.classList.add("disabled");
    if (entry.danger) item.classList.add("danger");

    if (icons) {
      const ic = document.createElement("span");
      ic.className = "menu-icon";
      if (entry.icon) ic.appendChild(icon(entry.icon));
      item.append(ic);
    }
    const label = document.createElement("span");
    label.className = "menu-label";
    label.textContent = entry.label;
    item.append(label);
    if (entry.detail) {
      const d = document.createElement("span");
      d.className = "menu-detail";
      d.textContent = entry.detail;
      d.title = entry.detail;
      item.classList.add("with-detail");
      item.appendChild(d);
    }
    if (entry.shortcut) {
      const sc = document.createElement("span");
      sc.className = "menu-shortcut";
      sc.textContent = shortcutLabel(entry.shortcut);
      item.appendChild(sc);
    }
    if (entry.toggle) {
      const sw = document.createElement("span");
      sw.className = "menu-switch" + (entry.checked ? " on" : "");
      item.appendChild(sw);
    } else if (entry.checked) {
      const check = document.createElement("span");
      check.className = "menu-check";
      check.appendChild(icon("check"));
      item.appendChild(check);
    }
    if (entry.submenu) {
      const arrow = document.createElement("span");
      arrow.className = "menu-arrow";
      arrow.appendChild(icon("chevron-right"));
      item.appendChild(arrow);
    }

    const index = menu.items.length;
    menu.items.push({ entry, el: item });
    item.addEventListener("mouseenter", () => {
      setActive(menu, index);
      clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(() => {
        if (entry.submenu && !entry.disabled) openSub(menu, index);
        else closeSub(menu);
      }, entry.submenu ? 120 : 200);
    });
    item.addEventListener("click", () => activateItem(menu, index));
    el.appendChild(item);
  }
  return menu;
}

function setActive(menu: OpenMenu, index: number) {
  menu.items[menu.active]?.el.classList.remove("active");
  menu.active = index;
  menu.items[index]?.el.classList.add("active");
  menu.items[index]?.el.scrollIntoView({ block: "nearest" });
}

function closeSub(menu: OpenMenu) {
  let c = menu.child;
  while (c) {
    c.el.remove();
    c = c.child;
  }
  menu.child = null;
}

function openSub(menu: OpenMenu, index: number) {
  const { entry, el } = menu.items[index];
  if (!entry.submenu) return;
  if (menu.child && menu.child.el.dataset.owner === String(index)) return;
  closeSub(menu);
  const sub = build(entry.submenu, menu);
  sub.el.dataset.owner = String(index);
  document.body.appendChild(sub.el);
  const r = el.getBoundingClientRect();
  place(sub.el, r.right - 2, r.top - 6, menu.el.getBoundingClientRect());
  menu.child = sub;
}

function activateItem(menu: OpenMenu, index: number) {
  const { entry } = menu.items[index];
  if (entry.disabled) return;
  if (entry.submenu) {
    openSub(menu, index);
    if (menu.child) setActive(menu.child, 0);
    return;
  }
  closeMenus();
  entry.action?.();
}

function deepest(): OpenMenu | null {
  let m = root;
  while (m?.child) m = m.child;
  return m;
}

function onDocMouseDown(e: MouseEvent) {
  const t = e.target as Node;
  let m = root;
  while (m) {
    if (m.el.contains(t)) return;
    m = m.child;
  }
  closeMenus();
}

function onKeyDown(e: KeyboardEvent) {
  const menu = deepest();
  if (!menu) return;
  const enabled = menu.items.map((it, i) => (it.entry.disabled ? -1 : i)).filter((i) => i >= 0);
  const move = (dir: number) => {
    if (!enabled.length) return;
    const pos = enabled.indexOf(menu.active);
    const next = pos < 0 ? (dir > 0 ? 0 : enabled.length - 1) : (pos + dir + enabled.length) % enabled.length;
    setActive(menu, enabled[next]);
  };
  let handled = true;
  switch (e.key) {
    case "ArrowDown":
      move(1);
      break;
    case "ArrowUp":
      move(-1);
      break;
    case "ArrowRight":
      if (menu.active >= 0 && menu.items[menu.active].entry.submenu) {
        openSub(menu, menu.active);
        if (menu.child) setActive(menu.child, 0);
      }
      break;
    case "ArrowLeft":
      if (menu.parent) closeSub(menu.parent);
      break;
    case "Enter":
    case " ":
      if (menu.active >= 0) activateItem(menu, menu.active);
      break;
    case "Escape":
      if (menu.parent) closeSub(menu.parent);
      else closeMenus();
      break;
    case "Tab":
      closeMenus();
      break;
    default:
      handled = false;
  }
  if (handled) {
    e.preventDefault();
    e.stopPropagation();
  }
}
