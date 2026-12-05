import { createElement } from "./dom.js";
import translations from "../../content/yugioh/deck-viewer-labels.js";

const siteRoot = new URL("../../", import.meta.url);
const decklistDirectory = new URL("assets/yugioh/decklists/", siteRoot);
const cardDirectory = new URL("assets/yugioh/cards/", siteRoot);
const sectionNames = ["main", "extra", "side"];
const markers = { "#main": "main", "#extra": "extra", "!side": "side" };
let databaseRequest;
let stylesheetLoaded = false;

export function parseYdk(source) {
  const sections = { main: [], extra: [], side: [] };
  const invalidLines = [];
  let section;

  // Normalize passcodes for lookup only. The downloadable file is never rewritten.
  for (const [index, rawLine] of source.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/).entries()) {
    const line = rawLine.replace(/^[ \t]+|[ \t]+$/g, "");
    if (Object.hasOwn(markers, line)) {
      section = markers[line];
    } else if (line && !line.startsWith("#")) {
      if (section && /^[0-9]{1,8}$/.test(line) && Number(line) > 0) {
        sections[section].push(String(Number(line)));
      } else {
        invalidLines.push(index + 1);
      }
    }
  }

  return { sections, invalidLines };
}

async function fetchFile(url) {
  const response = await fetch(url, { mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url.pathname}`);
  return response;
}

function loadDatabase() {
  databaseRequest ??= fetchFile(new URL("index.json", cardDirectory))
    .then(response => response.json())
    .then(database => {
      if (!database?.cards || !database?.aliases) throw new Error("Invalid card database");
      return database;
    })
    .catch(error => {
      // Share pending and successful requests. A future mount may retry a failure.
      databaseRequest = undefined;
      throw error;
    });
  return databaseRequest;
}

function groupCards(ids, database, labels) {
  const rows = new Map();
  for (const passcode of ids) {
    const id = Object.hasOwn(database.cards, passcode)
      ? passcode
      : database.aliases[passcode] ?? passcode;
    const card = database.cards[id];
    if (!rows.has(id)) rows.set(id, { id, card, name: card?.name ?? labels.unknownCard(id), count: 0 });
    rows.get(id).count++;
  }
  return [...rows.values()];
}

function button(label, className = "") {
  const control = createElement("button", className, label);
  control.type = "button";
  return control;
}

function cardArt(row, labels, lazy = false) {
  const art = createElement("span", "deck-viewer-art");
  const fallback = createElement("span", "deck-viewer-fallback", labels.missingImage);
  art.append(fallback);

  if (row.card?.image) {
    const image = createElement("img");
    image.alt = "";
    if (lazy) image.loading = "lazy";
    fallback.hidden = true;
    image.addEventListener("error", () => {
      image.remove();
      fallback.hidden = false;
    }, { once: true });
    image.src = new URL(`images/${row.id}.webp`, cardDirectory);
    art.append(image);
  }
  return art;
}

function createPreview(labels) {
  const dialog = createElement("dialog", "deck-viewer-dialog");
  const close = button(labels.close);
  close.autofocus = true;
  close.addEventListener("click", () => dialog.close());
  let opener;
  dialog.addEventListener("close", () => {
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  });

  return {
    dialog,
    open(row, trigger) {
      opener = trigger;
      dialog.setAttribute("aria-label", row.name);
      const content = createElement("div", "deck-viewer-preview");
      const details = createElement("div");
      const title = createElement("h3", "", row.name);
      if (row.card) title.lang = "en";
      details.append(title);

      const stats = createElement("dl");
      for (const [field, label] of Object.entries(labels.fields)) {
        const value = row.card?.[field];
        if (value === undefined || value === null || value === "") continue;
        const description = createElement("dd", "", String(value));
        if (typeof value === "string") description.lang = "en";
        stats.append(createElement("dt", "", label), description);
      }
      if (stats.childElementCount) details.append(stats);
      if (row.card?.description) {
        const effect = createElement("div", "deck-viewer-effect", row.card.description);
        effect.lang = "en";
        details.append(effect);
      }
      content.append(cardArt(row, labels), details);
      dialog.replaceChildren(close, content);
      dialog.showModal();
    },
  };
}

function renderSection(grid, section, preview, labels) {
  const heading = createElement("h3", "", section.heading);
  grid.append(heading);
  if (!section.rows.length) {
    grid.append(createElement("div", "", labels.empty));
    return;
  }

  const cards = createElement("ul", "deck-viewer-grid");
  for (const row of section.rows) {
    const item = createElement("li");
    const trigger = button("", "deck-viewer-card");
    const quantity = row.count > 1 ? `×${row.count}` : "";
    trigger.setAttribute("aria-label", quantity ? `${row.name} ${quantity}` : row.name);
    trigger.setAttribute("aria-haspopup", "dialog");
    if (row.card) trigger.lang = "en";
    trigger.append(cardArt(row, labels, true));
    if (quantity) trigger.append(createElement("span", "deck-viewer-quantity", quantity));
    // Missing metadata still leaves a readable card identifier on the tile.
    if (!row.card) trigger.append(createElement("span", "deck-viewer-card-name", row.name));
    trigger.addEventListener("click", () => preview.open(row, trigger));
    item.append(trigger);
    cards.append(item);
  }
  grid.append(cards);
}

function renderDeck(viewer, toolbar, status, sections, labels) {
  const preview = createPreview(labels);
  const grid = createElement("div", "deck-viewer-sections");
  const displayedSections = sections.filter(section => section.key === "main" || section.rows.length);
  for (const section of displayedSections) renderSection(grid, section, preview, labels);

  const text = displayedSections.map(({ heading, rows }) =>
    [heading, ...rows.map(row => `${row.count}x ${row.name}`)].join("\n")
  ).join("\n\n");
  const textView = createElement("pre", "deck-viewer-text", text);
  textView.tabIndex = 0;

  const visual = button(labels.visual);
  const textual = button(labels.textual);

  function setTextMode(enabled) {
    grid.hidden = enabled;
    textView.hidden = !enabled;
    visual.setAttribute("aria-pressed", String(!enabled));
    textual.setAttribute("aria-pressed", String(enabled));
  }

  visual.addEventListener("click", () => setTextMode(false));
  textual.addEventListener("click", () => setTextMode(true));

  const totals = { Monster: 0, Spell: 0, Trap: 0, Unknown: 0 };
  for (const { card, count } of sections[0].rows) {
    const category = card?.category;
    totals[Object.hasOwn(totals, category) ? category : "Unknown"] += count;
  }
  const stats = createElement("div", "deck-viewer-stats",
    labels.stats(totals.Monster, totals.Spell, totals.Trap, totals.Unknown));

  toolbar.prepend(visual, textual);
  viewer.append(grid, textView, stats, preview.dialog);
  status.hidden = !status.textContent;
  setTextMode(false);
}

export async function mountDeckViewer(viewer, language) {
  const labels = translations[language];
  if (!stylesheetLoaded) {
    const stylesheet = createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = new URL("assets/css/deck-viewer.css", siteRoot);
    document.head.append(stylesheet);
    stylesheetLoaded = true;
  }

  viewer.classList.add("deck-viewer");
  viewer.setAttribute("role", "group");
  viewer.setAttribute("aria-label", labels.viewer);
  const status = createElement("div", "deck-viewer-status", labels.loading);
  status.setAttribute("role", "status");
  const toolbar = createElement("div", "deck-viewer-controls");
  viewer.replaceChildren(toolbar, status);

  try {
    const url = new URL(viewer.dataset.decklist, siteRoot);
    if (!url.href.startsWith(decklistDirectory.href) ||
        !url.pathname.endsWith(".ydk") || url.search || url.hash) {
      throw new Error("Invalid local decklist path");
    }

    const download = createElement("a", "", labels.download);
    download.href = url;
    download.download = "";
    const response = await fetchFile(url);
    // Let the parser handle the BOM consistently with the maintainer's utility.
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const parsed = parseYdk(decoder.decode(await response.arrayBuffer()));
    if (!viewer.isConnected) return;
    toolbar.append(download);

    const warnings = [];
    if (parsed.invalidLines.length) {
      warnings.push(labels.invalidLines(parsed.invalidLines.join(", ")));
    }
    if (!sectionNames.some(key => parsed.sections[key].length)) {
      status.textContent = [labels.invalidFile, ...warnings].join(" ");
      return;
    }

    const database = await loadDatabase().catch(() => {
      warnings.push(labels.databaseError);
      return { cards: {}, aliases: {} };
    });
    if (!viewer.isConnected) return;

    const sections = sectionNames.map(key => ({
      key,
      heading: `${labels[key]} (${parsed.sections[key].length})`,
      rows: groupCards(parsed.sections[key], database, labels),
    }));
    status.textContent = warnings.join(" ");
    renderDeck(viewer, toolbar, status, sections, labels);
  } catch (error) {
    if (!viewer.isConnected) return;
    status.textContent = labels.loadError;
    console.warn("Decklist could not be loaded.", error);
  }
}
