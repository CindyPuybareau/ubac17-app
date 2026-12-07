// Affiches "À la une" déjà vues sur cet appareil : la fenêtre d'arrivée
// (highlight-popup.tsx) ne montre jamais deux fois la même. Même mécanique que
// dismissed-rsvp-popups.ts (tableau d'ids en JSON, plafonné).
const STORAGE_KEY = "ubac_seen_highlights";
const MAX_ENTRIES = 100;

// null = mémoire de l'appareil indisponible (navigation privée...). L'appelant
// n'ouvre alors rien : "C'est noté !" ne serait pas retenu et l'affiche reviendrait
// à chaque ouverture.
export function readSeenHighlightIds(): Set<string> | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return null;
  }
}

export function markHighlightSeen(id: string): void {
  try {
    const seen = readSeenHighlightIds() ?? new Set<string>();
    seen.add(id);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...seen].slice(-MAX_ENTRIES)));
  } catch {
    // best-effort
  }
}
