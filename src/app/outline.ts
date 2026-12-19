// Heading outline in the right sidebar.
import { EditorView } from "@codemirror/view";
import { collectHeadings, type Heading } from "../editor/headings";
import { settings, updateSettings } from "./settings";
import { active, on, setMode, type Doc } from "./workspace";

const panel = () => document.getElementById("outline")!;
const list = () => panel().querySelector<HTMLElement>(".outline-list")!;
let headings: Heading[] = [];
let timer = 0;

function collect(doc: Doc): Heading[] {
  return collectHeadings(doc.view.state).map((h) => ({ ...h, text: h.text || "(untitled)" }));
}

function render() {
  const doc = active;
  if (!doc || panel().hidden) return;
  headings = collect(doc);
  const el = list();
  if (!headings.length) {
    el.innerHTML = `<div class="outline-empty">No headings</div>`;
    return;
  }
  const min = Math.min(...headings.map((h) => h.level));
  el.replaceChildren(
    ...headings.map((h, i) => {
      const b = document.createElement("button");
      b.className = "outline-item";
      b.style.paddingLeft = `${8 + (h.level - min) * 14}px`;
      b.textContent = h.text;
      b.dataset.index = String(i);
      b.addEventListener("click", () => jump(h));
      return b;
    }),
  );
  markCurrent();
}

function markCurrent() {
  const doc = active;
  if (!doc || panel().hidden || !headings.length) return;
  const head = doc.view.state.selection.main.head;
  let current = -1;
  headings.forEach((h, i) => {
    if (h.from <= head) current = i;
  });
  list()
    .querySelectorAll<HTMLElement>(".outline-item")
    .forEach((el, i) => el.classList.toggle("current", i === current));
}

async function jump(h: Heading) {
  const doc = active;
  if (!doc) return;
  if (doc.mode === "read") await setMode(doc, "edit");
  const view = doc.view;
  view.dispatch({
    selection: { anchor: view.state.doc.lineAt(h.from).to },
    effects: EditorView.scrollIntoView(h.from, { y: "start", yMargin: 24 }),
  });
  view.focus();
}

function schedule() {
  clearTimeout(timer);
  timer = window.setTimeout(render, 250);
}

export function toggleOutline(force?: boolean) {
  const open = force ?? panel().hidden === true;
  panel().hidden = !open;
  document.getElementById("btn-outline")?.classList.toggle("active", open);
  updateSettings({ outlineOpen: open });
  if (open) render();
}

export function initOutline() {
  on("active", render);
  on("change", (d) => d === active && schedule());
  on("selection", (d) => d === active && markCurrent());
  if (settings.outlineOpen) toggleOutline(true);
}
