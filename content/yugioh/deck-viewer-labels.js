export default {
  en: {
    viewer: "Decklist",
    main: "Main Deck",
    extra: "Extra Deck",
    side: "Side Deck",
    visual: "Visual",
    textual: "Text",
    download: "Download YDK",
    loading: "Loading decklist…",
    loadError: "The decklist could not be loaded.",
    invalidFile: "This decklist contains no valid card IDs.",
    invalidLines: lines => `Ignored invalid decklist lines: ${lines}.`,
    databaseError: "Card details could not be loaded.",
    unknownCard: id => `Card #${id}`,
    missingImage: "Image unavailable",
    close: "Close preview",
    empty: "No cards.",
    stats: (monster, spell, trap, unknown) =>
      `Monsters ${monster} · Spells ${spell} · Traps ${trap}` +
      (unknown ? ` · Unknown ${unknown}` : ""),
    fields: {
      type: "Type", race: "Subtype", attribute: "Attribute", level: "Level",
      rank: "Rank", link: "Link Rating", scale: "Pendulum Scale", atk: "ATK", def: "DEF",
    },
  },
  it: {
    viewer: "Lista del mazzo",
    main: "Main Deck",
    extra: "Extra Deck",
    side: "Side Deck",
    visual: "Immagini",
    textual: "Testo",
    download: "Scarica YDK",
    loading: "Caricamento della lista…",
    loadError: "Impossibile caricare la lista del mazzo.",
    invalidFile: "La lista non contiene codici carta validi.",
    invalidLines: lines => `Righe non valide ignorate: ${lines}.`,
    databaseError: "Impossibile caricare i dettagli delle carte.",
    unknownCard: id => `Carta n. ${id}`,
    missingImage: "Immagine non disponibile",
    close: "Chiudi anteprima",
    empty: "Nessuna carta.",
    stats: (monster, spell, trap, unknown) =>
      `Mostri ${monster} · Magie ${spell} · Trappole ${trap}` +
      (unknown ? ` · Sconosciute ${unknown}` : ""),
    fields: {
      type: "Tipo", race: "Sottotipo", attribute: "Attributo", level: "Livello",
      rank: "Rango", link: "Valore Link", scale: "Valore Pendulum", atk: "ATK", def: "DEF",
    },
  },
};
