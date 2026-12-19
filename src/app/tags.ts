// Tags for completion: those in open documents, plus ones remembered from
// documents opened or saved before.
import { setTagProvider } from "../editor/tags";
import { documentTags } from "../render/frontmatter";
import { settings, updateSettings } from "./settings";
import { docs, on, type Doc } from "./workspace";

const MAX_KNOWN = 1000;

function remember(doc: Doc) {
  const tags = documentTags(doc.text);
  if (!tags.length) return;
  const known = new Set(settings.knownTags);
  const before = known.size;
  tags.forEach((t) => known.add(t));
  if (known.size !== before) updateSettings({ knownTags: [...known].slice(-MAX_KNOWN) });
}

export function initTags() {
  setTagProvider(() => {
    const all = new Set(settings.knownTags);
    for (const d of docs) documentTags(d.text).forEach((t) => all.add(t));
    return [...all].sort((a, b) => a.localeCompare(b));
  });
  on("saved", (d) => d && remember(d));
  on("tabs", () => docs.forEach(remember));
}
