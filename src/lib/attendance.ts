// Calculs de présences, sortis de dashboard/page.tsx (audit du 13/12) pour
// être testés (attendance.test.ts) -- logique inchangée. Purement en mémoire :
// aucune requête ici.
import { isExemptMatch } from "./match-display";

// Plain (non-component) helper so the "now" read doesn't happen inside the
// page component's own render body — matches the existing family-data.ts
// pattern of computing dates in ordinary functions, not inline in JSX/page
// logic.
export function findNextEventIdByTeamId(
  eventRows: {
    id: string;
    start_time: string;
    teams: unknown;
    title: string | null;
    event_type: string | null;
    cancelled_at?: string | null;
  }[],
  now: Date = new Date()
): Map<string, string> {
  const nowTs = now.getTime();
  const map = new Map<string, string>();
  eventRows.forEach((e) => {
    const team = e.teams as unknown as { id: string } | null;
    if (!team || map.has(team.id)) return;
    if (new Date(e.start_time).getTime() < nowTs) return;
    // Annulé ou exempt (07/12) : le "prochain événement" est le suivant.
    if (e.cancelled_at || isExemptMatch(e.event_type, e.title)) return;
    map.set(team.id, e.id);
  });
  return map;
}

// Retour de Cindy du 31/08 (chantier "un seul calcul de présences pour
// toute l'appli") : Bureau/Coach/Famille avaient chacun leur propre calcul
// de compteurs/présents — un vrai risque de divergence, déjà responsable
// d'un bug le 30/08 (Famille marchait, Bureau non, et inversement pour une
// fonctionnalité). Famille faisait mieux que Bureau/Coach sur un point
// précis : elle ne comptait que les réponses des joueurs réellement dans
// l'effectif de CET événement, jamais une réponse orpheline (joueur retiré
// de l'équipe depuis, etc.). Bureau/Coach comptaient toute réponse reçue
// pour l'événement, sans revérifier l'effectif. Le calcul unique ci-dessous
// reprend la méthode de Famille (la plus prudente) : sur les données
// actuelles (aucune réponse orpheline connue), le résultat affiché ne
// change nulle part ; si une incohérence apparaissait un jour, elle serait
// désormais ignorée partout, jamais comptée à tort quelque part.
//
// Statuts bruts, jamais pré-agrégés : chaque appelant (Bureau/Coach via
// fetchRsvpsByEvent, Famille via sa propre requête plus prudente,
// inchangée) construit cette même Map à partir de ses propres lignes, puis
// appelle buildRsvpCounts/buildPresentPlayers avec l'effectif de
// l'événement concerné — c'est cet effectif, pas la requête, qui fait la
// différence de prudence entre espaces.
export type RsvpEntry = { status: string | null; companions?: number };

export function buildRsvpStatusByEvent(
  rows: { event_id: string; player_id: string; status: string | null; companions?: number | null }[]
): Map<string, Map<string, RsvpEntry>> {
  const map = new Map<string, Map<string, RsvpEntry>>();
  rows.forEach((r) => {
    const byPlayer = map.get(r.event_id) ?? new Map<string, RsvpEntry>();
    byPlayer.set(r.player_id, { status: r.status, companions: r.companions ?? 0 });
    map.set(r.event_id, byPlayer);
  });
  return map;
}

export function buildRsvpCounts(
  statusByEvent: Map<string, Map<string, RsvpEntry>>,
  eventId: string,
  roster: { id: string }[]
) {
  const statuses = statusByEvent.get(eventId);
  let present = 0;
  let absent = 0;
  let late = 0;
  let answered = 0;
  roster.forEach((p) => {
    const status = statuses?.get(p.id)?.status;
    if (!status) return;
    answered += 1;
    if (status === "PRESENT") present += 1;
    else if (status === "ABSENT") absent += 1;
    else if (status === "LATE") late += 1;
  });
  return {
    present,
    absent,
    late,
    pending: Math.max(0, roster.length - answered),
  };
}

// Accompagnants déclarés (retour de Cindy du 19/11) : licenciés PRÉSENTS
// avec un nombre > 0, limités au roster passé s'il y en a un (Coach /
// Famille : seulement ce que ce compte a le droit de voir).
export function buildCompanionsByPlayer(
  statusByEvent: Map<string, Map<string, RsvpEntry>>,
  eventId: string,
  roster?: { id: string }[]
) {
  const out: Record<string, number> = {};
  const statuses = statusByEvent.get(eventId);
  if (!statuses) return out;
  const allowed = roster ? new Set(roster.map((p) => p.id)) : null;
  statuses.forEach((entry, playerId) => {
    if (entry.status !== "PRESENT" || !entry.companions || entry.companions <= 0) return;
    if (allowed && !allowed.has(playerId)) return;
    out[playerId] = entry.companions;
  });
  return out;
}

export function buildPresentPlayers(
  statusByEvent: Map<string, Map<string, RsvpEntry>>,
  eventId: string,
  roster: { id: string; first_name: string | null; last_name: string | null }[]
) {
  const statuses = statusByEvent.get(eventId);
  if (!statuses) return [];
  return roster
    .filter((p) => statuses.get(p.id)?.status === "PRESENT")
    .map((p) => ({
      id: p.id,
      firstName: p.first_name,
      lastName: p.last_name,
    }));
}

// Retour de Cindy du 11/09 ("qui est absent ?") : même principe que
// buildPresentPlayers ci-dessus, statut ABSENT plutôt que PRESENT --
// jamais de motif ici (reasonByKey n'est utilisé qu'avec AttendanceBadges,
// pas sur cette carte-ci, voir calendar-view.tsx/AbsentPlayersList).
export function buildAbsentPlayers(
  statusByEvent: Map<string, Map<string, RsvpEntry>>,
  eventId: string,
  roster: { id: string; first_name: string | null; last_name: string | null }[]
) {
  const statuses = statusByEvent.get(eventId);
  if (!statuses) return [];
  return roster
    .filter((p) => statuses.get(p.id)?.status === "ABSENT")
    .map((p) => ({
      id: p.id,
      firstName: p.first_name,
      lastName: p.last_name,
    }));
}

// Retour de Cindy du 18/09 ("voir aussi les joueurs en attente, partout où
// c'est nécessaire") : même principe que buildPresentPlayers/
// buildAbsentPlayers ci-dessus -- ici, personne du roster qui n'a encore
// aucune ligne de statut du tout (ni PRESENT, ni ABSENT, ni LATE), même
// définition que le compteur `pending` de buildRsvpCounts ci-dessus.
export function buildPendingPlayers(
  statusByEvent: Map<string, Map<string, RsvpEntry>>,
  eventId: string,
  roster: { id: string; first_name: string | null; last_name: string | null }[]
) {
  const statuses = statusByEvent.get(eventId);
  return roster
    .filter((p) => !statuses?.get(p.id)?.status)
    .map((p) => ({
      id: p.id,
      firstName: p.first_name,
      lastName: p.last_name,
    }));
}
