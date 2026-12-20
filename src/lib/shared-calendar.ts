import type { ChildEvent } from "@/app/enfant/view/child-dashboard";
import { isMatchType } from "@/app/dashboard/event-style";
import { isExemptMatch } from "@/lib/match-display";

// Calendrier partagé (20/12) : la page /calendrier/<code>, en lecture seule,
// pour des personnes extérieures au club (communication, photographe...).
// Les règles "ce qui sort du club" sont ici, en un seul endroit, testées dans
// shared-calendar.test.ts.

// Liste blanche : un nouveau type d'événement reste interne tant qu'on ne
// l'ajoute pas ici. REUNION (réunions Bureau/coachs) n'y figure pas.
export const SHARED_EVENT_TYPES = ["TRAINING", "MATCH", "FRIENDLY", "TOURNAMENT", "OTHER"] as const;

// Seules colonnes lues : jamais les consignes (notes), les personnes
// concernées, le code e-Marque ni le motif d'annulation, écrits pour le club.
export const SHARED_EVENT_COLUMNS =
  "id, title, event_type, is_home, location, salle, away_venue_address, start_time, end_time, team_id, target_team_ids, target_profile_ids, restricted_audience, team_score, opponent_score, cancelled_at";

export type SharedEventRow = {
  id: string;
  title: string | null;
  event_type: string | null;
  is_home: boolean | null;
  location: string | null;
  salle: string | null;
  away_venue_address: string | null;
  start_time: string;
  end_time: string | null;
  team_id: string | null;
  target_team_ids: string[] | null;
  target_profile_ids: string[] | null;
  restricted_audience: string | null;
  team_score: number | null;
  opponent_score: number | null;
  cancelled_at: string | null;
};

export type SharedTeam = { id: string; name: string | null; category: string | null };

export function isValidShareCode(code: string): boolean {
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(code);
}

// `teams` : les vraies équipes seulement (sans l'équipe démo). Un événement
// dont aucune équipe n'est dans cette liste ne sort pas.
export function toSharedEvents(rows: SharedEventRow[], teams: SharedTeam[]): ChildEvent[] {
  const nameById = new Map(teams.map((t) => [t.id, t.name]));

  return rows.flatMap((row) => {
    if (!(SHARED_EVENT_TYPES as readonly string[]).includes(row.event_type ?? "")) return [];
    if (row.restricted_audience || row.target_profile_ids?.length) return [];
    if (isExemptMatch(row.event_type, row.title)) return [];

    const concerned = row.team_id ? [row.team_id] : (row.target_team_ids ?? []);
    const known = concerned.filter((id) => nameById.has(id));
    if (concerned.length > 0 && known.length === 0) return [];

    return [
      {
        id: row.id,
        title: row.title,
        eventType: row.event_type,
        isHome: row.is_home,
        location: row.location,
        salle: row.salle,
        awayVenueAddress: row.away_venue_address,
        startTime: row.start_time,
        endTime: row.end_time,
        impactTime: null,
        teamId: row.team_id,
        targetTeamIds: row.team_id ? null : known,
        teamName: known.map((id) => nameById.get(id)).filter(Boolean).join(", ") || null,
        teamScore: row.team_score,
        opponentScore: row.opponent_score,
        isPaid: false,
        cancelledAt: row.cancelled_at,
        cancelledReason: null,
      },
    ];
  });
}

export type SharedEventKind = "all" | "matches" | "trainings" | "club";

function kindOf(eventType: string | null): SharedEventKind {
  if (eventType === "TRAINING") return "trainings";
  if (isMatchType(eventType) || eventType === "TOURNAMENT") return "matches";
  return "club";
}

// Un événement tout le club reste affiché quelle que soit l'équipe choisie,
// comme dans le reste de l'appli.
export function filterSharedEvents(
  events: ChildEvent[],
  { kind, teamIds }: { kind: SharedEventKind; teamIds: string[] | null }
): ChildEvent[] {
  return events.filter((e) => {
    if (kind !== "all" && kindOf(e.eventType) !== kind) return false;
    if (!teamIds) return true;
    const concerned = e.teamId ? [e.teamId] : (e.targetTeamIds ?? []);
    return concerned.length === 0 || concerned.some((id) => teamIds.includes(id));
  });
}
