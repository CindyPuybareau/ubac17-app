import type { SupabaseClient } from "@supabase/supabase-js";

// Retour de Cindy du 10/11 ("Événements à la une") : mise en avant
// visuelle gérée par le Bureau, visible par tout le club (table
// featured_highlights, 20261120100000_featured_highlights.sql) --
// indépendante du calendrier, avec un rattachement optionnel à un vrai
// événement (event_id). Une seule requête, appelée une fois par page
// serveur (page.tsx, enfant/view/page.tsx) et descendue en props --
// jamais une requête séparée par espace.
export type FeaturedHighlight = {
  id: string;
  title: string;
  imageUrl: string | null;
  linkUrl: string | null;
  endDate: string | null;
  eventId: string | null;
  eventStartTime: string | null;
  createdAt: string;
};

// Jour de l'événement lié, à l'heure de Paris (une soirée à 23 h UTC tombe déjà
// le lendemain en France), au format AAAA-MM-JJ.
export function highlightEventDay(highlight: FeaturedHighlight): string | null {
  return highlight.eventStartTime ? parisDay(new Date(highlight.eventStartTime)) : null;
}

function parisDay(date: Date): string {
  return date.toLocaleDateString("fr-CA", { timeZone: "Europe/Paris" });
}

// Affiche à ouvrir à l'arrivée (highlight-popup.tsx) : la plus récente pas
// encore vue, parmi celles qui sont encore d'actualité :
// - liée à un événement : jusqu'au jour de l'événement compris ;
// - sans événement : pendant ses 3 premières semaines. Beaucoup d'affiches
//   n'ont pas de date de fin, et un nouveau membre ne doit pas voir défiler
//   toutes les annonces de la saison.
const POPUP_MAX_AGE_DAYS = 21;

export function pickHighlightToOpen(
  highlights: FeaturedHighlight[],
  seenIds: Set<string>,
  now: Date
): FeaturedHighlight | null {
  const today = parisDay(now);
  const oldestAllowed = now.getTime() - POPUP_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  return (
    highlights
      .filter((h) => {
        if (seenIds.has(h.id)) return false;
        const eventDay = highlightEventDay(h);
        return eventDay ? eventDay >= today : new Date(h.createdAt).getTime() >= oldestAllowed;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  );
}

export async function getActiveFeaturedHighlights(
  supabase: SupabaseClient
): Promise<FeaturedHighlight[]> {
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("featured_highlights")
    .select("id, title, image_url, link_url, end_date, event_id, created_at, events(start_time)")
    .or(`end_date.is.null,end_date.gte.${today}`)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    console.error("[featured-highlights] lecture a échoué:", error);
    return [];
  }

  return (data ?? []).map((row) => {
    const event = row.events as unknown as { start_time: string } | null;
    return {
      id: row.id,
      title: row.title,
      imageUrl: row.image_url,
      linkUrl: row.link_url,
      endDate: row.end_date,
      eventId: row.event_id,
      eventStartTime: event?.start_time ?? null,
      createdAt: row.created_at,
    };
  });
}
