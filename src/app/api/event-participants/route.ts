import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { groupByFamily } from "@/lib/event-companions";

// "Qui sera là ?" sur un événement tout le club (retour de Cindy du 07/12 :
// "voir les autres participants, comme le voit le Bureau, sans l'Excel").
//
// Route à part plutôt qu'une règle RLS élargie : les familles ne doivent lire
// ni les absents, ni les réponses des autres événements. Elle ne renvoie que
// les NOMS des présents et un total, jamais d'identifiant ni d'équipe.
// Appelée seulement quand la personne ouvre la liste (club-participants.tsx) :
// rien de plus au chargement du tableau de bord.
type ParticipantRow = {
  player_id: string;
  companions: number | null;
  players: {
    first_name: string | null;
    last_name: string | null;
    profile_id: string | null;
    archived_at: string | null;
    parent_player: { parent_id: string }[];
    team_players: { teams: { is_demo: boolean | null } | null }[];
  } | null;
};

export async function GET(request: Request) {
  const eventId = new URL(request.url).searchParams.get("eventId");
  if (!eventId || !/^[0-9a-f-]{36}$/i.test(eventId)) {
    return NextResponse.json({ error: "eventId requis." }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Non authentifié." }, { status: 401 });
  }

  const service = createServiceClient();
  // L'événement est lu avec le compte de la personne (ses propres droits).
  // Un compte tout juste créé, relié à personne au club, n'a pas à voir les
  // noms des membres : il faut une fiche, un enfant, une équipe coachée ou un
  // rôle au Bureau.
  const [eventRes, ownRes, childRes, coachRes, adminRes] = await Promise.all([
    supabase
      .from("events")
      .select("event_type, team_id, target_team_ids, target_profile_ids, cancelled_at, ask_companions")
      .eq("id", eventId)
      .maybeSingle(),
    service.from("players").select("id").eq("profile_id", user.id).is("archived_at", null).limit(1),
    service
      .from("parent_player")
      .select("players!inner(id)")
      .eq("parent_id", user.id)
      .is("players.archived_at", null)
      .limit(1),
    service.from("team_coaches").select("team_id").eq("coach_id", user.id).limit(1),
    supabase.rpc("is_club_admin"),
  ]);

  const isMember =
    Boolean(ownRes.data?.length) ||
    Boolean(childRes.data?.length) ||
    Boolean(coachRes.data?.length) ||
    adminRes.data === true;
  const event = eventRes.data;
  // Tout le club seulement : ni équipe, ni équipes ciblées, ni personnes
  // ciblées ("À faire"), ni réunion.
  const isWholeClub =
    event !== null &&
    !event.team_id &&
    !event.target_team_ids?.length &&
    !event.target_profile_ids?.length &&
    event.event_type !== "REUNION" &&
    event.event_type !== "TRAINING" &&
    !event.cancelled_at;
  if (!isMember || !isWholeClub) {
    return NextResponse.json({ error: "Liste non disponible." }, { status: 403 });
  }

  const { data, error } = await service
    .from("rsvps")
    .select(
      "player_id, companions, players(first_name, last_name, profile_id, archived_at, parent_player(parent_id), team_players(teams(is_demo)))"
    )
    .eq("event_id", eventId)
    .eq("status", "PRESENT");
  if (error) {
    console.error(`[event-participants] lecture échouée (event ${eventId}):`, error);
    return NextResponse.json({ error: "Impossible de charger la liste." }, { status: 500 });
  }

  // Mêmes règles que la carte du Bureau (page.tsx, wholeClubRoster) : ni fiche
  // démo, ni fiche archivée sans équipe.
  const rows = ((data ?? []) as unknown as ParticipantRow[]).filter(({ players: p }) => {
    if (!p) return false;
    if (p.team_players.length === 0) return !p.archived_at;
    return p.team_players.some((tp) => !tp.teams?.is_demo);
  });

  // Accompagnants comptés une fois par famille, comme pour le Bureau.
  const links = rows.flatMap(({ player_id, players: p }) =>
    [...(p?.parent_player ?? []).map((l) => l.parent_id), ...(p?.profile_id ? [p.profile_id] : [])].map(
      (parent_id) => ({ parent_id, player_id })
    )
  );
  const companionsById = new Map(rows.map((r) => [r.player_id, r.companions ?? 0]));
  const companions = event.ask_companions
    ? groupByFamily(
        rows.map((r) => r.player_id),
        links
      ).reduce((sum, ids) => sum + Math.max(0, ...ids.map((id) => companionsById.get(id) ?? 0)), 0)
    : 0;

  return NextResponse.json({
    present: rows.map(({ players: p }) => ({ firstName: p?.first_name ?? null, lastName: p?.last_name ?? null })),
    companions,
  });
}
