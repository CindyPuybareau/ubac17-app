import type { SupabaseClient } from "@supabase/supabase-js";
import { getCurrentSeasonLabel, getCurrentSeasonWindow } from "./season";
import { getVolunteerNeedsByEventId, type VolunteerNeed } from "@/app/dashboard/event-volunteer-needs";
import { getMatchOfficialRolesByEventId, type MatchOfficialAssignment } from "@/app/dashboard/match-official-roles";
import { runBatched, Semaphore } from "./batch";
import { listTeamsForOfficialMatches } from "./teams";
import { getCachedTeams } from "./reference-cache";
import { isExemptMatch } from "./match-display";
import type { FfbbRankingEntry } from "./ffbb";
import { normalizeFfbbPhase, type FfbbPhase } from "./ffbb-phase";

// "Tableau de bord" (retour de Cindy du 13/09, "ce que tu mettrais dans le
// tableau de bord... photo d'équipe, nombre de joueurs, matchs officiels/
// amicaux joués, points marqués, saison en cours, prochain événement") :
// un résumé qui reflète l'ESPACE où on est déjà, jamais un sélecteur manuel
// (retour de Cindy, "je souhaiterais voir ce qui concerne l'espace en
// lui-même") -- teamIds décide ce périmètre :
// - null  -> Bureau/commission : club entier, aucune équipe en particulier.
// - [...] -> Coach/Famille : la ou les équipes concernées (coachées, ou
//   celles de tous les enfants/du joueur), cumulées si plusieurs.
// Une seule fonction pour les deux cas plutôt que deux blocs de requêtes
// dupliqués -- le "cumul si plusieurs équipes" tombe naturellement en
// sommant sur teamIds, sans branche séparée à maintenir.
//
// Retour de Cindy du 13/09 ("la carte prochain événement ne doit pas être
// en lecture seule... vue carte complète, même design") : nextEvent porte
// désormais tout ce qu'il faut pour afficher la même carte interactive que
// week-strip-banner.tsx (DayEventCard) -- besoins d'organisation
// (event_volunteer_needs, réutilise getVolunteerNeedsByEventId telle
// quelle) et, pour la Famille uniquement, qui répond pour qui (rsvpPlayers,
// voir rsvpCandidates plus bas). Bureau/Coach n'ont jamais de rsvpPlayers
// (aucune fiche joueur propre à répondre présent/absent pour son propre
// événement).
export type NextEventSource = "bureau" | "coach" | "family";

export type NextEventRsvpPlayer = { id: string; name: string; status: string };

export type SpaceDashboardNextEvent = {
  id: string;
  title: string | null;
  eventType: string | null;
  startTime: string;
  // Ajoutés le 14/09 (retour de Cindy, "les cartes du tableau de bord ne
  // ressemblent pas à celles du calendrier") : même parité d'info que
  // WeekStripEvent (week-strip-banner.tsx), la carte étant partagée.
  endTime: string | null;
  impactTime: string | null;
  notes: string | null;
  // Retour de Cindy du 30/10 ("un créneau annulé") : null = actif, même
  // parité que WeekStripEvent (week-strip-banner.tsx).
  cancelledAt: string | null;
  cancelledReason: string | null;
  isPaid: boolean;
  paymentLink: string | null;
  location: string | null;
  salle: string | null;
  awayVenueAddress: string | null;
  isHome: boolean | null;
  teamName: string | null;
  // "Organisation match à domicile" (retour de Cindy du 17/09) : cible la
  // notification (bell/push coachesOnly) sur l'équipe du match.
  teamId: string | null;
  source: NextEventSource;
  rsvpPlayers: NextEventRsvpPlayer[];
  // Ajoutés le 14/09 (retour de Cindy, "les coachs voient les présents/
  // absents... duplication de l'événement à venir") : même bloc que
  // WeekStripEvent (week-strip-banner.tsx) -- comptage sur l'effectif
  // complet de l'événement, listes nominatives incluses.
  rsvpCounts: { present: number; absent: number; late: number; pending: number };
  presentPlayers: { id: string; firstName: string | null; lastName: string | null }[];
  absentPlayers: { id: string; firstName: string | null; lastName: string | null }[];
  // Retour de Cindy du 18/09 ("voir aussi les joueurs en attente, partout
  // où c'est nécessaire") : même principe que presentPlayers/absentPlayers
  // ci-dessus.
  pendingPlayers: { id: string; firstName: string | null; lastName: string | null }[];
  needs: VolunteerNeed[];
  // Retour du Bureau du 04/11 ("U9 Mixte, un seul coach") : même champ que
  // WeekStripEvent (week-strip-banner.tsx), la carte étant partagée.
  openToClubHelpers: boolean;
  // "Organisation match à domicile" (retour de Cindy du 17/09) : même bloc
  // que WeekStripEvent (week-strip-banner.tsx), la carte étant partagée.
  matchOfficials: MatchOfficialAssignment[];
  // Toujours true ici (vraie donnée) -- neutralisé à false uniquement côté
  // Espace Enfant, juste après cet appel (voir enfant/view/page.tsx, même
  // frontière que needs=[]/paymentLink=null).
  matchOfficialsEnabled: boolean;
  // Retour de Cindy du 30/09 ("équipes sœurs") -- corrigé après coup (audit
  // du 30/09, "boutons de gestion actifs sur un match d'équipe sœur") :
  // vrai quand row.team_id fait partie de siblingTeamIds (paramètre de
  // getSpaceDashboardSummary) -- même marqueur que AdminUpcomingEvent
  // (page.tsx)/WeekStripEvent (week-strip-banner.tsx), pour que la carte
  // "Prochain événement" du Tableau de bord reste elle aussi lecture seule
  // sur un match sœur.
  readOnlyExternal?: boolean;
};

// Retour de Cindy du 20/09 ("mes deux enfants sont mélangés... un coach qui
// coache plusieurs équipes, il lui faut des données séparées pour chaque
// équipe") : une entrée par équipe de teamIds, calculée à partir des MÊMES
// requêtes déjà groupées (roster/matchs), jamais une requête de plus par
// équipe -- juste regroupées par team_id au lieu d'être sommées en un seul
// total. Toujours vide quand teamIds est null (Bureau, club entier :
// aucune séparation par équipe n'a de sens là) ou contient une seule
// équipe (le résumé plat existant suffit déjà, voir singleTeamId/photoUrl/
// playerCount/official/friendly ci-dessous, inchangés pour ce cas).
// Retour de Cindy du 13/11 ("un peu de fun") : derniers matchs joués (score
// saisi), du plus récent au plus ancien -- pastilles V/D "forme du moment"
// du tableau de bord. Au plus RECENT_RESULTS_PER_TYPE par type (officiels
// / amicaux) : le composant choisit selon le filtre Officiels/Amicaux/Tous.
export type SpaceDashboardRecentResult = {
  id: string;
  eventType: "MATCH" | "FRIENDLY";
  startTime: string;
  title: string | null;
  teamName: string | null;
  teamScore: number;
  opponentScore: number;
};

export type SpaceDashboardTeamStats = {
  teamId: string;
  teamName: string | null;
  category: string | null;
  photoUrl: string | null;
  playerCount: number;
  official: { played: number; points: number; won: number };
  friendly: { played: number; points: number; won: number };
  recentResults: SpaceDashboardRecentResult[];
  // Retour de Cindy du 20/09 ("je n'ai pas les prochains événements des
  // U13M ni des U13M-1") : le prochain événement de CETTE équipe
  // précisément (son propre jour le plus proche, pas celui, partagé, de
  // l'équipe globalement la plus proche -- voir son calcul dans
  // space-dashboard.ts).
  nextEvents: SpaceDashboardNextEvent[];
  // Retour de Cindy du 01/10 ("le classement apparaisse dans le tableau de
  // bord aussi") : instantané déjà présent en base (team_rankings, écrit
  // chaque lundi par scripts/sync-ffbb-all.ts) -- lu ici en même temps que
  // le reste, jamais un nouvel appel FFBB. Vide pour une équipe mère sans
  // lien FFBB (U13M, U18M, Séniors M...), comme official/friendly plus haut.
  ranking: FfbbRankingEntry[];
  // Retour de Cindy du 09/11 ("le classement correspond à quoi, phase 2 ?
  // ce serait bien de l'indiquer") : cette vignette montre déjà toujours la
  // phase la plus récente (voir le commentaire du 28/10 sur
  // latestPhaseByTeam, juste en dessous) -- jamais affichée jusqu'ici.
  // Phase 1 par défaut (ranking vide : la valeur n'a alors aucune
  // importance, FfbbRankingTable ne rend rien).
  rankingPhase: FfbbPhase;
};

export type SpaceDashboardSummary = {
  // Retour de Cindy du 20/09 : voir SpaceDashboardTeamStats ci-dessus.
  byTeam: SpaceDashboardTeamStats[];
  // Non-null seulement quand teamIds contient EXACTEMENT une équipe : une
  // photo unique n'a de sens que pour une seule équipe à la fois (voir son
  // commentaire dans space-dashboard-summary.tsx pour le repli visuel).
  photoUrl: string | null;
  // Id de cette équipe unique, pour le bouton d'envoi de photo (Bureau/
  // coach de CETTE équipe seulement, voir la policy du bucket
  // team-photos). Null dans tous les autres cas (club entier, plusieurs
  // équipes) -- pas de bouton d'envoi alors, une photo n'a pas de
  // destination unique où se ranger.
  singleTeamId: string | null;
  playerCount: number;
  // Non-null seulement pour le club entier (teamIds === null) : le nombre
  // d'équipes n'a pas de sens une fois qu'on est déjà dans une équipe
  // précise.
  teamCount: number | null;
  // "won" ajouté le 14/09 (nouvelle grille KPI 2x2, "Victoires" plutôt
  // qu'"Équipes" -- pertinent aussi bien pour le club entier que pour une
  // seule équipe, contrairement à teamCount ci-dessus, toujours null hors
  // Bureau).
  official: { played: number; points: number; won: number };
  friendly: { played: number; points: number; won: number };
  // Club entier (Bureau) ou toutes les équipes de la personne : voir
  // SpaceDashboardRecentResult.
  recentResults: SpaceDashboardRecentResult[];
  // Retour de Cindy du 14/09 ("le bureau n'a pas qu'un seul entraînement de
  // prévu cette semaine... si plusieurs événements dans la journée, pouvoir
  // les visualiser") : TOUS les événements du jour le plus proche (pas
  // juste le tout premier) -- un tableau plutôt qu'un événement unique,
  // vide si rien à venir.
  nextEvents: SpaceDashboardNextEvent[];
  seasonLabel: string;
  // Retour de Cindy du 12/11 ("taux de présence aux entraînements... repère
  // les équipes qui décrochent") : Bureau uniquement (club entier, teamIds
  // null), mois en cours, entraînements déjà passés et non annulés.
  // Décision de Cindy du 12/11 ("un non-votant est considéré comme absent") :
  // rate = présents / places attendues (effectif x entraînements) -- le
  // premier calcul, sur les seules réponses, donnait 100 % aux Babys avec
  // 10 réponses sur 27 enfants. lowest/highest : équipes au taux le plus
  // bas/haut, parmi celles qui ont au moins MIN_EXPECTED_FOR_RANKING places
  // attendues. null hors Bureau, ou sans entraînement passé ce mois-ci.
  trainingAttendance: {
    rate: number;
    expected: number;
    lowest: { teamName: string; rate: number } | null;
    // Retour de Cindy du 12/11 : l'équipe la PLUS présente, en vert
    // au-dessus de la moins présente -- même seuil de réponses.
    highest: { teamName: string; rate: number } | null;
  } | null;
};

const MIN_EXPECTED_FOR_RANKING = 10;

const EMPTY_MATCH_STATS = { played: 0, points: 0, won: 0 };

const RECENT_RESULTS_PER_TYPE = 10;

// Garde les RECENT_RESULTS_PER_TYPE plus récents de chaque type, du plus
// récent au plus ancien.
function keepRecentResults(list: SpaceDashboardRecentResult[]): SpaceDashboardRecentResult[] {
  const sorted = [...list].sort((a, b) => b.startTime.localeCompare(a.startTime));
  const official = sorted.filter((r) => r.eventType === "MATCH").slice(0, RECENT_RESULTS_PER_TYPE);
  const friendly = sorted.filter((r) => r.eventType === "FRIENDLY").slice(0, RECENT_RESULTS_PER_TYPE);
  return [...official, ...friendly].sort((a, b) => b.startTime.localeCompare(a.startTime));
}

// Retour de Cindy du 13/09 : même bug/même correctif que respondingPlayers
// (calendar-view.tsx) -- teamId ET target_team_ids tous deux vides encode
// "Tous les groupes", pas "personne n'est concerné".
function isConcernedByEvent(
  p: { teamIds: string[] },
  event: { team_id: string | null; target_team_ids: string[] | null }
) {
  const isClubWideEvent = !event.team_id && (!event.target_team_ids || event.target_team_ids.length === 0);
  return (
    isClubWideEvent ||
    (event.team_id !== null && p.teamIds.includes(event.team_id)) ||
    (event.target_team_ids?.some((id) => p.teamIds.includes(id)) ?? false)
  );
}

export async function getSpaceDashboardSummary(
  supabase: SupabaseClient,
  teamIds: string[] | null,
  source: NextEventSource,
  // Retour de Cindy du 13/09 ("pour les parents pouvoir y répondre ici") :
  // uniquement fourni côté Famille -- l'ensemble des joueurs (self ou
  // enfants) dont on doit vérifier s'ils sont concernés par le prochain
  // événement, et donc leur faire porter un bouton Présent/Absent. Jamais
  // fourni côté Bureau/Coach (rsvpPlayers restera toujours vide pour eux,
  // ce qui est le comportement voulu -- même règle que DayEventCard).
  rsvpCandidates: { id: string; name: string; teamIds: string[] }[] = [],
  // Retour de Cindy du 14/09 ("ça rame en local"... "je n'arrive pas à me
  // connecter") : ces requêtes ne passaient par AUCUN plafond, alors que
  // tout le reste de page.tsx respecte scrupuleusement le Semaphore
  // partagé (voir batch.ts) pour ne jamais dépasser les 15 connexions
  // Postgres de l'offre Supabase -- un seul chargement (Bureau, Coach OU
  // Famille) ajoutait jusqu'à 8 requêtes strictement simultanées en plus
  // de tout le reste, assez pour déclencher un vrai "statement timeout"
  // Postgres sur une requête complètement différente (getEventTasksByEventId,
  // vu dans les logs). Optionnel avec un plafond local par défaut : cette
  // fonction reste appelable isolément (tests, un futur appelant qui
  // n'aurait pas encore de Semaphore partagé) sans jamais planter.
  dbLimit: Semaphore | number = 4,
  // Retour de Cindy du 14/09 ("les enfants n'ont pas les présents/absents
  // visibles... carte du calendrier = carte du tableau de bord partout") :
  // le remède RLS du même jour (family_teammate_roster plutôt qu'un embed
  // direct sur players) casse silencieusement l'Espace Enfant -- cette vue
  // filtre sur auth.uid()/auth.jwt(), qui n'existe tout simplement pas
  // pour un appel service_role (enfant/view/page.tsx, aucune session
  // utilisateur classique) : 0 ligne visible, roster vide, plus aucun
  // présent/absent. true UNIQUEMENT pour un appelant service_role, déjà
  // hors RLS par construction (service_role la contourne de toute façon
  // sur players) -- toujours côté serveur, jamais un client authentifié
  // classique (Bureau/Coach/Famille gardent la vue, seul rempart contre
  // la fuite corrigée le 28/08 pour EUX).
  trustedRosterAccess = false,
  // Retour de Cindy du 30/09 ("équipes sœurs") -- corrigé après coup (audit
  // du 30/09) : ids des équipes sœurs déjà mêlées à `teamIds` par
  // l'appelant (page.tsx) pour que leurs matchs/stats remontent -- ce
  // paramètre-ci sert UNIQUEMENT à marquer readOnlyExternal sur les
  // entrées nextEvents correspondantes, jamais à filtrer quoi que ce soit
  // (teamIds reste la seule source de vérité pour "quels matchs charger").
  siblingTeamIds: string[] = []
): Promise<SpaceDashboardSummary> {
  const seasonLabel = getCurrentSeasonLabel();

  // Retour de Cindy du 06/09 (Sandrine Manzelle) et principe déjà établi
  // ailleurs dans ce fichier : un compte cumulant plusieurs casquettes peut
  // très bien n'avoir, ponctuellement, aucune équipe concernée (ex. un
  // coach entre deux saisons, sans équipe encore affectée) -- court-circuit
  // plutôt que des requêtes filtrées sur un tableau vide (qui renverraient
  // silencieusement zéro ligne de toute façon, mais sans jamais l'exprimer
  // clairement).
  if (teamIds !== null && teamIds.length === 0) {
    return {
      trainingAttendance: null,
      byTeam: [],
      photoUrl: null,
      singleTeamId: null,
      playerCount: 0,
      teamCount: null,
      official: { ...EMPTY_MATCH_STATS },
      friendly: { ...EMPTY_MATCH_STATS },
      recentResults: [],
      nextEvents: [],
      seasonLabel,
    };
  }

  const { startIso, endIso } = getCurrentSeasonWindow();
  const singleTeamId = teamIds && teamIds.length === 1 ? teamIds[0] : null;
  // Même normalisation que runBatched (batch.ts) : un Semaphore déjà
  // construit passe tel quel (le Semaphore PARTAGÉ de page.tsx, dans
  // l'usage réel), un simple nombre en construit un local -- getVolunteer
  // NeedsByEventId n'accepte qu'un vrai Semaphore, jamais un nombre.
  const semaphore = dbLimit instanceof Semaphore ? dbLimit : new Semaphore(dbLimit);

  // is_demo (retour de Cindy du 11/11, "199 joueurs alors qu'on a 193
  // membres... y a pas de la démo dans la vraie appli ?") : ce résumé club
  // entier (teamIds null, Bureau) ne filtrait l'équipe démo nulle part --
  // ni le compteur "Joueurs" (players sans jointure équipe), ni "Matchs
  // joués/Victoires/Points marqués" (events sans filtre d'équipe pour ce
  // cas précis). getCachedTeams (reference-cache.ts, caché 45s) : zéro
  // aller-retour de plus dans l'immense majorité des cas. Une équipe
  // précise (Coach/Famille, teamIds non null) n'a de toute façon jamais
  // l'équipe démo dans SA PROPRE liste -- sans effet pour elle.
  const demoTeamIds =
    teamIds === null
      ? new Set((await getCachedTeams()).data?.filter((t) => t.is_demo).map((t) => t.id) ?? [])
      : new Set<string>();

  const nowIso = new Date().toISOString();
  const [rosterRes, teamCountRes, teamsMetaRes, rankingsRes, matchesRes, upcomingRes, demoPlayerLinksRes, attendanceRes] = await runBatched(
    [
      () =>
        teamIds === null
          ? supabase.from("players").select("id", { count: "exact", head: true }).is("archived_at", null)
          : supabase.from("team_players").select("player_id, team_id").in("team_id", teamIds),
      () =>
        teamIds === null
          ? supabase.from("teams").select("id", { count: "exact", head: true }).eq("is_demo", false)
          : Promise.resolve({ count: null, data: null, error: null }),
      // Retour de Cindy du 20/09 ("données séparées pour chaque équipe") :
      // élargie de "juste la photo de l'équipe unique" à "nom/catégorie/
      // photo de CHAQUE équipe de teamIds", en une seule requête -- sert à
      // la fois au repli plat existant (singleTeamId) et au détail par
      // équipe (byTeam) juste en dessous. Toujours vide pour le club
      // entier (teamIds null), comme avant.
      // Retour de l'audit du 05/10 ("il faut revoir les requêtes") :
      // redemandait "teams" directement à chaque chargement du Tableau de
      // bord (Bureau/Coach/Famille/Enfant, le plus fréquent de toute
      // l'appli) au lieu de réutiliser le cache partagé 45s déjà en place
      // (getCachedTeams, reference-cache.ts) -- filtré sur teamIds en
      // mémoire plutôt qu'en base, même résultat.
      () =>
        teamIds && teamIds.length > 0
          ? getCachedTeams().then((res) => ({
              data: (res.data ?? [])
                .filter((t) => teamIds.includes(t.id))
                .map((t) => ({ id: t.id, name: t.name, category: t.category, photo_url: t.photo_url })),
              error: res.error,
            }))
          : Promise.resolve({ data: null, error: null }),
      // Retour de Cindy du 01/10 ("le classement apparaisse dans le tableau
      // de bord aussi") : même lot déjà groupé, une requête de plus plutôt
      // qu'un aller-retour séparé côté navigateur -- jamais pour le Bureau
      // (club entier, aucune équipe précise à classer).
      () =>
        teamIds && teamIds.length > 0
          ? supabase
              .from("team_rankings")
              .select("team_id, sort_order, position, label, points, previous_ranking, is_own_team, logo, ffbb_phase")
              .in("team_id", teamIds)
              .order("sort_order", { ascending: true })
          : Promise.resolve({ data: null, error: null }),
      // Matchs (officiels = MATCH, amicaux = FRIENDLY) de la saison en
      // cours, avec un score déjà enregistré -- un match programmé mais
      // pas encore joué (ou dont le score a été oublié) ne doit compter
      // ni dans "joués" ni dans les points. Un tournoi (TOURNAMENT) n'a
      // pas de score unique opposant deux équipes au sens propre --
      // volontairement hors de ces deux compteurs.
      () => {
        let q = supabase
          .from("events")
          .select("id, event_type, team_score, opponent_score, team_id, start_time, title, teams(name)")
          .in("event_type", ["MATCH", "FRIENDLY"])
          .gte("start_time", startIso)
          .lt("start_time", endIso)
          .not("team_score", "is", null);
        if (teamIds !== null) q = q.in("team_id", teamIds);
        return q;
      },
      // Retour de Cindy du 20/09 ("je n'ai pas les prochains événements des
      // U13M ni des U13M-1") : remplace l'ancienne sonde en deux temps
      // (juste la date du tout premier événement, puis une deuxième
      // requête bornée à CETTE seule journée) -- fondée sur une seule
      // journée PARTAGÉE, elle ne pouvait montrer que les équipes dont le
      // prochain événement tombait pile le même jour que la toute première
      // équipe. Une seule requête plus large (60 jours, plafonnée) à la
      // place : moins d'aller-retours qu'avant (une requête en moins), le
      // détail par équipe (jour propre à CHAQUE équipe) se calcule ensuite
      // en mémoire, voir byTeam plus bas.
      () => {
        const horizonIso = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();
        let q = supabase
          .from("events")
          .select(
            "id, title, event_type, start_time, end_time, impact_time, notes, location, salle, away_venue_address, is_home, team_id, target_team_ids, cancelled_at, cancelled_reason, open_to_club_helpers, teams(name), collectes(payment_link)"
          )
          .gte("start_time", nowIso)
          .lt("start_time", horizonIso)
          .order("start_time", { ascending: true })
          .limit(300);
        if (teamIds !== null) q = q.in("team_id", teamIds);
        return q;
      },
      // Démo (voir demoTeamIds plus haut) : liste des joueurs de l'équipe
      // démo, pour les soustraire du compteur "Joueurs" club entier --
      // minuscule (une poignée de lignes), jamais pour Coach/Famille.
      () =>
        teamIds === null && demoTeamIds.size > 0
          ? supabase.from("team_players").select("player_id").in("team_id", Array.from(demoTeamIds))
          : Promise.resolve({ data: [] as { player_id: string }[], error: null }),
      // Présence aux entraînements (Bureau, 12/11) : agrégée en base, une
      // ligne par équipe (voir la migration training_presence_by_team).
      () => {
        if (teamIds !== null) return Promise.resolve({ data: null, error: null });
        const now = new Date();
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
        return supabase.rpc("training_presence_by_team", { p_from: monthStart, p_to: nowIso });
      },
    ],
    semaphore
  );

  const demoPlayerCount = new Set(
    ((demoPlayerLinksRes as { data: { player_id: string }[] | null }).data ?? []).map((r) => r.player_id)
  ).size;

  const playerCount =
    teamIds === null
      ? Math.max(0, ((rosterRes as { count: number | null }).count ?? 0) - demoPlayerCount)
      : new Set(
          ((rosterRes as { data: { player_id: string }[] | null }).data ?? []).map((r) => r.player_id)
        ).size;

  type MatchRow = {
    id: string;
    event_type: string;
    team_score: number | null;
    opponent_score: number | null;
    team_id: string | null;
    start_time: string;
    title: string | null;
    teams: { name: string | null } | { name: string | null }[] | null;
  };
  const matchRows = (matchesRes.data ?? []) as unknown as MatchRow[];
  const toRecentResult = (m: MatchRow): SpaceDashboardRecentResult => ({
    id: m.id,
    eventType: m.event_type === "MATCH" ? "MATCH" : "FRIENDLY",
    startTime: m.start_time,
    title: m.title,
    teamName: (Array.isArray(m.teams) ? m.teams[0]?.name : m.teams?.name) ?? null,
    teamScore: m.team_score ?? 0,
    opponentScore: m.opponent_score ?? 0,
  });
  const official = { ...EMPTY_MATCH_STATS };
  const friendly = { ...EMPTY_MATCH_STATS };
  const clubRecent: SpaceDashboardRecentResult[] = [];
  matchRows
    // Démo (voir demoTeamIds plus haut) : un match de l'équipe démo ne
    // compte ni dans "Matchs joués", ni "Victoires", ni "Points marqués"
    // du club entier -- sans effet pour Coach/Famille (teamIds n'inclut
    // jamais l'équipe démo pour un vrai compte).
    .filter((m) => !m.team_id || !demoTeamIds.has(m.team_id))
    .forEach((m) => {
      const bucket = m.event_type === "MATCH" ? official : friendly;
      bucket.played += 1;
      bucket.points += m.team_score ?? 0;
      if ((m.team_score ?? 0) > (m.opponent_score ?? 0)) bucket.won += 1;
      clubRecent.push(toRecentResult(m));
    });
  const recentResults = keepRecentResults(clubRecent);

  // Retour de Cindy du 20/09 ("mes deux enfants sont mélangés... données
  // séparées pour chaque équipe") : même lignes que playerCount/official/
  // friendly juste au-dessus, simplement regroupées par team_id au lieu
  // d'être sommées ensemble -- aucune requête supplémentaire, juste une
  // deuxième lecture en mémoire des mêmes résultats déjà reçus.
  const teamsMetaById = new Map(
    (
      (teamsMetaRes.data ?? []) as {
        id: string;
        name: string | null;
        category: string | null;
        photo_url: string | null;
      }[]
    ).map((t) => [t.id, t])
  );
  const rosterPlayerIdsByTeam = new Map<string, Set<string>>();
  ((rosterRes as { data: { player_id: string; team_id: string }[] | null }).data ?? []).forEach((r) => {
    const set = rosterPlayerIdsByTeam.get(r.team_id) ?? new Set<string>();
    set.add(r.player_id);
    rosterPlayerIdsByTeam.set(r.team_id, set);
  });
  const matchStatsByTeam = new Map<
    string,
    {
      official: typeof EMPTY_MATCH_STATS;
      friendly: typeof EMPTY_MATCH_STATS;
      recent: SpaceDashboardRecentResult[];
    }
  >();
  matchRows.forEach((m) => {
    if (!m.team_id) return;
    const entry =
      matchStatsByTeam.get(m.team_id) ??
      { official: { ...EMPTY_MATCH_STATS }, friendly: { ...EMPTY_MATCH_STATS }, recent: [] };
    entry.recent.push(toRecentResult(m));
    const bucket = m.event_type === "MATCH" ? entry.official : entry.friendly;
    bucket.played += 1;
    bucket.points += m.team_score ?? 0;
    if ((m.team_score ?? 0) > (m.opponent_score ?? 0)) bucket.won += 1;
    matchStatsByTeam.set(m.team_id, entry);
  });
  // Retour de Cindy du 01/10 ("le classement apparaisse dans le tableau de
  // bord aussi") : même lecture en mémoire des lignes déjà reçues (voir
  // rankingsRes plus haut) que matchStatsByTeam ci-dessus -- déjà triées
  // par sort_order (la requête l'ordonne), donc l'ordre de poule est
  // préservé sans tri supplémentaire ici.
  const rankingRows = (rankingsRes.data ?? []) as {
    team_id: string;
    position: string;
    label: string;
    points: string;
    previous_ranking: number | null;
    is_own_team: boolean;
    logo: string | null;
    ffbb_phase: number | null;
  }[];
  // Retour de Cindy du 28/10 ("onglet Phase 1 / Phase 2") : cette vignette
  // compacte du Tableau de bord n'a pas la place pour un onglet -- montre
  // toujours la phase la plus récente qui existe pour chaque équipe (2 dès
  // qu'elle est enregistrée, sinon 1), jamais un mélange des deux. Le
  // détail complet avec le vrai sélecteur de phase reste sur la carte
  // Classement de Matchs officiels/Résultats (calendar-view.tsx).
  const latestPhaseByTeam = new Map<string, number>();
  rankingRows.forEach((r) => {
    const phase = normalizeFfbbPhase(r.ffbb_phase);
    latestPhaseByTeam.set(r.team_id, Math.max(latestPhaseByTeam.get(r.team_id) ?? phase, phase));
  });
  const rankingByTeam = new Map<string, FfbbRankingEntry[]>();
  rankingRows.forEach((r) => {
    if (normalizeFfbbPhase(r.ffbb_phase) !== latestPhaseByTeam.get(r.team_id)) return;
    const list = rankingByTeam.get(r.team_id) ?? [];
    list.push({
      position: r.position,
      label: r.label,
      points: r.points,
      previousRanking: r.previous_ranking,
      isOwnTeam: r.is_own_team,
      logo: r.logo,
    });
    rankingByTeam.set(r.team_id, list);
  });
  const byTeamRaw: SpaceDashboardTeamStats[] =
    teamIds === null
      ? []
      : teamIds.map((id) => {
          const meta = teamsMetaById.get(id);
          const stats = matchStatsByTeam.get(id);
          return {
            teamId: id,
            teamName: meta?.name ?? null,
            category: meta?.category ?? null,
            photoUrl: meta?.photo_url ?? null,
            playerCount: rosterPlayerIdsByTeam.get(id)?.size ?? 0,
            official: stats?.official ?? { ...EMPTY_MATCH_STATS },
            friendly: stats?.friendly ?? { ...EMPTY_MATCH_STATS },
            recentResults: keepRecentResults(stats?.recent ?? []),
            ranking: rankingByTeam.get(id) ?? [],
            rankingPhase: normalizeFfbbPhase(latestPhaseByTeam.get(id)),
            // Rempli plus bas (nextEventsByTeamId), une fois le jour propre
            // à CETTE équipe calculé -- voir le retour de Cindy du 20/09
            // au-dessus de SpaceDashboardTeamStats.
            nextEvents: [] as SpaceDashboardNextEvent[],
          };
        });
  // Retour de Cindy du 30/09 ("Séniors M avant Séniors 1... U13M avant
  // U13M-1, ça n'a jamais quasi aucun match") : même règle déjà établie
  // pour "Matchs officiels"/"Résultats" (listTeamsForOfficialMatches,
  // lib/teams.ts, retour du 21/09) -- une équipe mère sans suffixe
  // ("Séniors M", "U13M", "U18M") ne joue quasiment jamais elle-même
  // directement, ce sont ses déclinaisons ("Séniors 1", "U13M-1"...) qui
  // jouent. Ce tableau de bord n'affichant justement QUE des statistiques
  // de matchs (officiels/amicaux joués, points, victoires), la même
  // exclusion s'applique ici -- pas une nouvelle règle inventée, la même
  // réutilisée. Une équipe mère SANS déclinaison dans la liste de CETTE
  // personne (ex. un coach qui ne coache QUE "Séniors M") reste affichée
  // normalement : listTeamsForOfficialMatches ne l'exclut jamais dans ce
  // cas (voir sa propre logique, par liste individuelle, jamais par
  // catalogue club entier).
  const byTeamKeptIds = new Set(
    listTeamsForOfficialMatches(
      byTeamRaw.map((t) => ({ id: t.teamId, name: t.teamName, category: t.category }))
    ).map((t) => t.id)
  );
  const byTeam = byTeamRaw.filter((t) => byTeamKeptIds.has(t.teamId));

  type EventRow = {
    id: string;
    title: string | null;
    event_type: string | null;
    start_time: string;
    // Ajoutés le 14/09 (retour de Cindy, "les cartes du tableau de bord ne
    // ressemblent pas à celles du calendrier") : même parité d'info que
    // renderEventCard (calendar-view.tsx) sur la carte DayEventCard
    // réutilisée ici -- ces champs n'étaient jusqu'ici même pas
    // sélectionnés par cette requête.
    end_time: string | null;
    impact_time: string | null;
    notes: string | null;
    location: string | null;
    salle: string | null;
    away_venue_address: string | null;
    is_home: boolean | null;
    team_id: string | null;
    target_team_ids: string[] | null;
    cancelled_at: string | null;
    cancelled_reason: string | null;
    open_to_club_helpers: boolean | null;
    teams: { name: string | null } | null;
    // "Événement payant" (voir resolvePaidInfo, page.tsx) : dérivé de la
    // présence d'une collecte rattachée (collectes.event_id), jamais
    // stocké sur events -- même jointure inverse, réduite au seul champ
    // dont cette carte a besoin (pas de liste de participants ici).
    collectes: { payment_link: string | null } | { payment_link: string | null }[] | null;
  };

  // Version réduite de resolvePaidInfo (page.tsx) : cette carte n'affiche
  // que le badge "Payant" + le bouton "Payer", jamais la liste des
  // inscrits -- pas besoin de porter collecteId/paidAmount/paidParticipants
  // jusqu'ici.
  function resolvePaidFields(collectes: EventRow["collectes"]): {
    isPaid: boolean;
    paymentLink: string | null;
  } {
    const rows = Array.isArray(collectes) ? collectes : collectes ? [collectes] : [];
    return rows.length > 0
      ? { isPaid: true, paymentLink: rows[0].payment_link }
      : { isPaid: false, paymentLink: null };
  }

  // Bornes du jour d'un événement donné, en heure de Paris -- même idiome
  // que /api/cron/match-reminders (jamais le fuseau du runtime, UTC sur
  // Vercel, qui ferait glisser la frontière du jour).
  function dayEndFor(startIso: string): string {
    const parisRef = new Date(new Date(startIso).toLocaleString("en-US", { timeZone: "Europe/Paris" }));
    return new Date(parisRef.getFullYear(), parisRef.getMonth(), parisRef.getDate() + 1).toISOString();
  }

  // Exempt (07/12) : jamais le "prochain événement" d'une équipe, on passe au
  // suivant qui a vraiment lieu. Équipe démo (voir demoTeamIds plus haut) :
  // jamais dans les prochains événements du club entier -- elle apparaissait
  // encore ici sur le tableau de bord du Bureau (retour de Cindy du 13/12).
  const allUpcoming = ((upcomingRes.data ?? []) as unknown as EventRow[]).filter(
    (r) => !isExemptMatch(r.event_type, r.title) && !(r.team_id && demoTeamIds.has(r.team_id))
  );

  // Retour de Cindy du 20/09 ("je n'ai pas les prochains événements des
  // U13M ni des U13M-1") : plus une seule fenêtre "jour" partagée par
  // toutes les équipes (celle de l'équipe globalement la plus proche),
  // mais une fenêtre PAR équipe -- son propre jour le plus proche à elle.
  // allUpcoming est déjà trié par start_time croissant (voir la requête
  // plus haut), donc le premier élément rencontré pour chaque équipe est
  // forcément son plus proche.
  const dayRows: EventRow[] = allUpcoming.length > 0 ? allUpcoming.filter((r) => r.start_time < dayEndFor(allUpcoming[0].start_time)) : [];
  const dayRowsByTeam = new Map<string, EventRow[]>();
  if (teamIds !== null) {
    const dayEndByTeam = new Map<string, string>();
    allUpcoming.forEach((r) => {
      if (!r.team_id) return;
      if (!dayEndByTeam.has(r.team_id)) dayEndByTeam.set(r.team_id, dayEndFor(r.start_time));
    });
    allUpcoming.forEach((r) => {
      if (!r.team_id) return;
      const end = dayEndByTeam.get(r.team_id);
      if (end && r.start_time < end) {
        const list = dayRowsByTeam.get(r.team_id) ?? [];
        list.push(r);
        dayRowsByTeam.set(r.team_id, list);
      }
    });
  }

  // Union des deux jeux d'événements ci-dessus (jour partagé + jour propre
  // à chaque équipe) : une seule série de requêtes needs/matchOfficials/
  // roster/rsvps pour tout le monde, jamais une par équipe.
  const relevantRowsById = new Map<string, EventRow>();
  dayRows.forEach((r) => relevantRowsById.set(r.id, r));
  dayRowsByTeam.forEach((rows) => rows.forEach((r) => relevantRowsById.set(r.id, r)));
  const relevantRows = Array.from(relevantRowsById.values());

  let nextEvents: SpaceDashboardNextEvent[] = [];
  const nextEventsByTeamId = new Map<string, SpaceDashboardNextEvent[]>();
  if (relevantRows.length > 0) {
    const eventIds = relevantRows.map((r) => r.id);
    // Réutilise telle quelle la même fonction que le reste de l'appli
    // (VolunteerNeedsPanel, calendar-view.tsx...) -- jamais une requête
    // event_volunteer_needs/signups dupliquée ici. Un seul appel pour
    // TOUS les événements du jour plutôt qu'un par carte.
    // "Organisation match à domicile" (retour de Cindy du 17/09) :
    // matchOfficialsByEventId, même principe que needsByEventId.
    //
    // Ces quatre lectures (besoins, officiels, liens d'effectif, présences)
    // ne dépendent que de eventIds/teamIds, jamais les unes des autres --
    // lancées ensemble plutôt qu'à la queue leu leu (elles s'enchaînaient
    // jusqu'ici une par une), toujours sous le même plafond partagé
    // (semaphore). Seuls les noms de l'effectif (plus bas) attendent les
    // liens.
    let linksQuery = supabase.from("team_players").select("team_id, player_id");
    if (teamIds !== null) linksQuery = linksQuery.in("team_id", teamIds);
    // Une seule requête rsvps pour tous les événements du jour à la fois,
    // sur TOUT l'effectif (retour de Cindy du 13/09, "pour les parents
    // pouvoir y répondre ici") -- jamais un 2e .in("player_id", ...) en plus
    // de .in("event_id", ...) : même classe de bug que l'incident du 30/08
    // (batch.ts), une URL démesurée sur un effectif de club entier. eventIds
    // reste petit (un seul jour), donc seul lui filtre côté requête ; le
    // rapprochement par joueur se fait en mémoire plus bas.
    const [needsByEventId, matchOfficialsByEventId, [{ data: linkRows }, { data: rsvpRows }]] = await Promise.all([
      getVolunteerNeedsByEventId(supabase, eventIds, semaphore),
      getMatchOfficialRolesByEventId(supabase, eventIds, semaphore),
      runBatched(
        [
          () => linksQuery,
          () => supabase.from("rsvps").select("event_id, player_id, status").in("event_id", eventIds),
        ],
        semaphore
      ),
    ]);

    // Retour de Cindy du 14/09 ("les coachs voient les présents/absents...
    // duplication de l'événement à venir") : même bloc compteurs +
    // "Qui sera là ?"/"Qui est absent ?" que renderEventCard
    // (calendar-view.tsx), sur tous les espaces -- besoin de l'effectif
    // COMPLET (pas seulement rsvpCandidates, qui ne couvre que les
    // enfants de la Famille pour son propre bouton). Un joueur peut
    // apparaître dans plusieurs lignes team_players (multi-équipes) :
    // dédupliqué par id, ses team_id cumulés pour repasser dans
    // isConcernedByEvent.
    //
    // Bug trouvé le 14/09 (retour de Cindy, "8 présentes à l'entraînement
    // mais je n'en vois qu'une, la mienne") : un embed direct
    // team_players.players(...) ne renvoyait, pour un parent, QUE ses
    // propres enfants -- la policy RLS "select own or linked players" ne
    // laisse un parent lire que ses fiches liées, jamais celles de ses
    // coéquipiers (la policy plus permissive a été retirée le 28/08 au
    // profit de family_teammate_roster, précisément pour cette raison,
    // voir 20261029000000_family_teammate_roster_view.sql -- déjà
    // contourné ainsi pour "Mon Équipe" côté Famille, page.tsx). Même
    // remède ici : team_players donne les liens (id/équipe, jamais
    // filtrés), family_teammate_roster donne les noms (vue dédiée,
    // conçue pour être lisible par le Bureau ET tout parent/coach d'un
    // coéquipier).
    const rosterPlayerIds = Array.from(new Set((linkRows ?? []).map((r) => r.player_id)));
    // trustedRosterAccess (service_role, Espace Enfant) : la vue plus haut
    // ne peut rien renvoyer sans auth.uid()/auth.jwt() -- lecture directe
    // de players à la place, sans risque puisque déjà hors RLS par
    // construction et strictement limitée à 3 colonnes (id/prénom/nom),
    // jamais le reste de la fiche.
    const [{ data: rosterNameRows }] = await runBatched(
      [
        () =>
          rosterPlayerIds.length === 0
            ? Promise.resolve({
                data: [] as { id: string; first_name: string | null; last_name: string | null }[],
                error: null,
              })
            : trustedRosterAccess
              ? supabase.from("players").select("id, first_name, last_name").in("id", rosterPlayerIds)
              : supabase.from("family_teammate_roster").select("id, first_name, last_name").in("id", rosterPlayerIds),
      ],
      semaphore
    );
    const nameById = new Map((rosterNameRows ?? []).map((p) => [p.id, p]));
    const rosterByPlayerId = new Map<
      string,
      { id: string; firstName: string | null; lastName: string | null; teamIds: string[] }
    >();
    (linkRows ?? []).forEach((r) => {
      const name = nameById.get(r.player_id);
      // Cas normalement impossible (tout joueur d'une équipe visible via
      // teamIds est forcément couvert par family_teammate_roster) -- même
      // filet de sécurité que page.tsx, pas de ligne fantôme sans nom.
      if (!name) return;
      const existing = rosterByPlayerId.get(r.player_id);
      if (existing) existing.teamIds.push(r.team_id);
      else
        rosterByPlayerId.set(r.player_id, {
          id: r.player_id,
          firstName: name.first_name,
          lastName: name.last_name,
          teamIds: [r.team_id],
        });
    });
    const fullRoster = Array.from(rosterByPlayerId.values());

    const statusByEventAndPlayer = new Map<string, string>();
    ((rsvpRows ?? []) as { event_id: string; player_id: string; status: string }[]).forEach((r) => {
      statusByEventAndPlayer.set(`${r.event_id}:${r.player_id}`, r.status);
    });

    const siblingTeamIdSet = new Set(siblingTeamIds);
    function buildNextEvent(row: EventRow): SpaceDashboardNextEvent {
      const paidFields = resolvePaidFields(row.collectes);
      const eventRoster = fullRoster.filter((p) => isConcernedByEvent(p, row));
      let present = 0;
      let absent = 0;
      let late = 0;
      let answered = 0;
      const presentPlayers: { id: string; firstName: string | null; lastName: string | null }[] = [];
      const absentPlayers: { id: string; firstName: string | null; lastName: string | null }[] = [];
      const pendingPlayers: { id: string; firstName: string | null; lastName: string | null }[] = [];
      eventRoster.forEach((p) => {
        const status = statusByEventAndPlayer.get(`${row.id}:${p.id}`);
        if (!status) {
          pendingPlayers.push(p);
          return;
        }
        answered += 1;
        if (status === "PRESENT") {
          present += 1;
          presentPlayers.push(p);
        } else if (status === "ABSENT") {
          absent += 1;
          absentPlayers.push(p);
        } else if (status === "LATE") {
          late += 1;
        }
      });
      return {
        id: row.id,
        title: row.title,
        eventType: row.event_type,
        startTime: row.start_time,
        endTime: row.end_time,
        impactTime: row.impact_time,
        notes: row.notes,
        cancelledAt: row.cancelled_at,
        cancelledReason: row.cancelled_reason,
        isPaid: paidFields.isPaid,
        paymentLink: paidFields.paymentLink,
        location: row.location,
        salle: row.salle,
        awayVenueAddress: row.away_venue_address,
        isHome: row.is_home,
        teamName: row.teams?.name ?? null,
        teamId: row.team_id,
        source,
        rsvpPlayers: rsvpCandidates
          .filter((p) => isConcernedByEvent(p, row))
          .map((p) => ({
            id: p.id,
            name: p.name,
            status: statusByEventAndPlayer.get(`${row.id}:${p.id}`) ?? "PENDING",
          })),
        rsvpCounts: { present, absent, late, pending: Math.max(0, eventRoster.length - answered) },
        presentPlayers,
        absentPlayers,
        pendingPlayers,
        needs: needsByEventId[row.id] ?? [],
        openToClubHelpers: Boolean(row.open_to_club_helpers),
        matchOfficials: matchOfficialsByEventId[row.id] ?? [],
        matchOfficialsEnabled: true,
        readOnlyExternal: Boolean(row.team_id && siblingTeamIdSet.has(row.team_id)),
      };
    }

    nextEvents = dayRows.map(buildNextEvent);
    dayRowsByTeam.forEach((rows, teamId) => {
      nextEventsByTeamId.set(teamId, rows.map(buildNextEvent));
    });
  }

  byTeam.forEach((t) => {
    t.nextEvents = nextEventsByTeamId.get(t.teamId) ?? [];
  });

  let trainingAttendance: SpaceDashboardSummary["trainingAttendance"] = null;
  if (teamIds === null) {
    const rows = (
      (attendanceRes as { data: { team_id: string; present_count: number; expected_count: number }[] | null }).data ?? []
    ).filter((r) => !demoTeamIds.has(r.team_id));
    const present = rows.reduce((sum, r) => sum + r.present_count, 0);
    const expected = rows.reduce((sum, r) => sum + r.expected_count, 0);
    if (expected > 0) {
      const teamNameById = new Map(((await getCachedTeams()).data ?? []).map((t) => [t.id, t.name]));
      let lowest: { teamName: string; rate: number } | null = null;
      let highest: { teamName: string; rate: number } | null = null;
      for (const r of rows) {
        if (r.expected_count < MIN_EXPECTED_FOR_RANKING) continue;
        const rate = Math.min(100, (r.present_count / r.expected_count) * 100);
        const entry = { teamName: teamNameById.get(r.team_id) ?? "Équipe", rate };
        if (!lowest || rate < lowest.rate) lowest = entry;
        if (!highest || rate > highest.rate) highest = entry;
      }
      // Une seule équipe éligible : elle serait à la fois la plus et la
      // moins présente -- rien à comparer, on n'affiche ni l'une ni l'autre.
      if (lowest && highest && lowest.teamName === highest.teamName) {
        lowest = null;
        highest = null;
      }
      trainingAttendance = { rate: Math.min(100, (present / expected) * 100), expected, lowest, highest };
    }
  }

  return {
    trainingAttendance,
    byTeam,
    photoUrl: (singleTeamId && teamsMetaById.get(singleTeamId)?.photo_url) ?? null,
    singleTeamId,
    playerCount,
    teamCount: teamIds === null ? (teamCountRes as { count: number | null }).count ?? 0 : null,
    official,
    friendly,
    recentResults,
    nextEvents,
    seasonLabel,
  };
}
