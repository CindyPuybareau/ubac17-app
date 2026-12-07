"use client";

import { useMemo, useState } from "react";
import {
  CalendarDays,
  LayoutDashboard,
  LogOut,
  ScrollText,
  Shield,
  Users,
} from "lucide-react";
import DocumentsPanel from "@/components/club-documents";
import BoutiqueCard from "./boutique-card";
import ExcluSponsorCard from "./exclu-sponsor-card";
import FeaturedHighlightsCard from "./featured-highlights-card";
import {
  DESKTOP_HIGHLIGHTS_SPAN_CLASSES,
  DESKTOP_ROW_CLASSES,
  MOBILE_ACTION_ROW_CLASSES,
  MOBILE_HIGHLIGHTS_WRAPPER_CLASSES,
} from "./kpi-grid-classes";
import type { FeaturedHighlight } from "@/lib/featured-highlights";
import { avatarColor } from "@/lib/avatar-color";
import { isExemptMatch } from "@/lib/match-display";
import { sortTeamsByGroup, groupTeamsByPrimarySecondary, getSiblingTeamIds } from "@/lib/teams";
import CalendarView, { type CalendarRsvpPlayer } from "./calendar-view";
import FamilyTeamCard, { type FamilyTeamCardData } from "./family-team-card";
import FamilyAttendanceRequests from "./family-attendance-requests";
import PendingRsvpPopup, { type PendingRsvpItem } from "./pending-rsvp-popup";
import RsvpButtons from "./rsvp-buttons";
import FamilyAttendanceSummary from "./family-attendance-summary";
import CalendarSubscribe from "./calendar-subscribe";
import FamilyCotisationCard from "./family-cotisation-card";
import EventCotisationsCard from "./event-cotisations-card";
import PenalitesCard from "./penalites-card";
import ChildAccessManager from "./child-access-manager";
import SpaceDashboardSummary from "./space-dashboard-summary";
import type { SpaceDashboardSummary as SpaceDashboardSummaryData } from "@/lib/space-dashboard";
import WeekStripBanner, { type WeekStripEvent } from "./week-strip-banner";
import AdminSidebar, { type AdminSection } from "./admin-sidebar";
import SponsorsDisplay from "./sponsors-display";
import type {
  AdminCotisation,
  AdminMemberTeam,
  AdminPenalite,
  AdminUpcomingEvent,
  SponsorDisplay,
} from "./page";
import type { BirthdaySource } from "./birthdays";
import type { CarpoolOffer, EventRoleType, EventTasksState } from "./event-tasks";
import type { VolunteerNeed } from "./event-volunteer-needs";

// Retour de Cindy du 07/09 ("2 jours avant l'événement") : la popup ne
// doit pas surgir pour un événement encore lointain, seulement une fois
// l'échéance proche.
const RSVP_POPUP_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

// Fonction ordinaire (voir son appel dans FamilyView) : la lecture de
// l'heure courante reste hors du corps du composant, règle
// react-hooks/purity -- même principe que pendingRequests dans
// family-attendance-requests.tsx.
function computePendingRsvpItems(
  players: CalendarRsvpPlayer[],
  events: AdminUpcomingEvent[],
  statusByKey: Record<string, string>
): PendingRsvpItem[] {
  const nowMs = Date.now();
  return players
    .map((p): PendingRsvpItem | null => {
      const nextEvent = events
        .filter((e) => {
          // Aucune réponse à demander pour un exempt ou un événement annulé (07/12).
          if (e.cancelledAt || isExemptMatch(e.event_type, e.title)) return false;
          const startMs = new Date(e.start_time).getTime();
          return startMs >= nowMs && startMs - nowMs <= RSVP_POPUP_WINDOW_MS;
        })
        .filter((e) =>
          e.teamId || e.targetTeamIds
            ? (e.teamId && p.teamIds.includes(e.teamId)) ||
              (e.targetTeamIds?.some((id) => p.teamIds.includes(id)) ?? false)
            : true
        )
        .sort((a, b) => a.start_time.localeCompare(b.start_time))[0];
      if (!nextEvent) return null;
      const status = statusByKey[`${nextEvent.id}:${p.id}`];
      if (status === "PRESENT" || status === "ABSENT" || status === "LATE") return null;
      return {
        id: p.id,
        name: p.name,
        event: {
          id: nextEvent.id,
          title: nextEvent.title,
          event_type: nextEvent.event_type,
          start_time: nextEvent.start_time,
          location: nextEvent.location,
          salle: nextEvent.salle,
        },
      };
    })
    .filter((item): item is PendingRsvpItem => item !== null);
}

// Navigation à 2 onglets, zéro redondance : "Planning & Matchs" concentre
// tout ce qui est chronologique (prochain rendez-vous en tête, puis tous
// les événements à venir avec la même carte interactive partout), "Mon
// Équipe" concentre tout ce qui est identitaire (qui coache, qui joue,
// où en est la cotisation). Plus aucune donnée n'apparaît sous deux formes
// différentes selon l'onglet où on se trouve.
export default function FamilyView({
  events,
  rsvpPlayers,
  rsvpStatusByKey,
  birthdayMembers,
  teamCards,
  clubTeams,
  tasksByEventId,
  carpoolByEventId,
  eventRoles,
  volunteerNeedsByEventId,
  cotisations,
  penalites,
  sponsorDisplay = [],
  dashboardSummary,
  officialsTrombinoscopePath,
  headerWeekEvents,
  showHeaderWeekBanner,
  featuredHighlights,
  showChildAccess = true,
}: {
  // Bloc "Accès enfant" (audit visuel du 12/11) : voir buildFamilyView
  // (page.tsx) -- uniquement dans "Mes enfants" quand cet onglet existe.
  showChildAccess?: boolean;
  events: AdminUpcomingEvent[];
  rsvpPlayers: CalendarRsvpPlayer[];
  rsvpStatusByKey: Record<string, string>;
  birthdayMembers: BirthdaySource[];
  teamCards: FamilyTeamCardData[];
  // Retour de Cindy du 30/09 ("équipes sœurs") : catalogue complet du club
  // -- nécessaire pour résoudre nom/catégorie des équipes sœurs (jamais
  // dans teamCards, qui ne porte que les équipes réelles de la famille).
  clubTeams: AdminMemberTeam[];
  tasksByEventId: Record<string, EventTasksState>;
  carpoolByEventId: Record<string, CarpoolOffer[]>;
  eventRoles: EventRoleType[];
  // Besoins en bénévoles (buvette, table de marque...) des événements club
  // ciblés/ouverts à tous — affichés en lecture "Je m'en occupe" seulement,
  // jamais en gestion (réservée au Bureau, voir admin-view.tsx).
  volunteerNeedsByEventId: Record<string, VolunteerNeed[]>;
  cotisations: AdminCotisation[];
  // Lecture seule (retour de Cindy du 2026-08-22) : toutes celles de tous
  // les enfants, saisies par le Bureau (voir penalites-manager.tsx).
  penalites: AdminPenalite[];
  sponsorDisplay?: SponsorDisplay[];
  // Retour de Cindy du 13/09 ("ce que tu mettrais dans le tableau de
  // bord") : résumé de l'union des équipes de CE sous-ensemble de joueurs
  // (space-dashboard.ts) -- "Mon équipe" et "Mes enfants" en reçoivent
  // chacun un différent (voir buildFamilyView, page.tsx), calculé sur la
  // bonne liste à chaque fois.
  dashboardSummary: SpaceDashboardSummaryData;
  // Retour de Cindy du 08/10 ("trombinoscope officiels... concerne les
  // parents, les coachs et le bureau") : chemin unique, club entier --
  // transmis à DocumentsPanel (lecture seule, jamais d'envoi côté Famille)
  // et à CalendarView (bouton sur la carte de match à domicile).
  officialsTrombinoscopePath?: string | null;
  // Retour de Cindy du 09/11 ("basculer le bandeau 'Cette semaine' dans le
  // Tableau de bord, pas l'ajouter en plus") : vivait au-dessus des 3
  // onglets Bureau/Coach/Famille (page.tsx), visible quel que soit l'onglet
  // ouvert -- rendu désormais ici, uniquement dans l'onglet "Tableau de
  // bord". Données et condition d'affichage inchangées (même calcul
  // qu'avant, juste déplacé), voir page.tsx.
  headerWeekEvents: WeekStripEvent[];
  showHeaderWeekBanner: boolean;
  // Retour de Cindy du 10/11 ("Événements à la une") : club entier,
  // actives seulement -- carte Tableau de bord, à côté de BoutiqueCard.
  featuredHighlights: FeaturedHighlight[];
}) {
  const iconClass = "h-4 w-4 shrink-0";

  // Sélecteur d'enfant : n'a de sens qu'à partir de deux. Avec un seul
  // enfant, une puce unique ne ferait qu'occuper de la place.
  // Retour de Cindy du 2026-08-22 : plus de vue "Tous" combinée — avec
  // plusieurs enfants, un seul est affiché à la fois, jamais mélangé.
  // Présélectionne le premier enfant plutôt que null (qui signifiait
  // "Tous" avant ce changement).
  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(
    () => rsvpPlayers[0]?.id ?? null
  );
  // Retour de Cindy du 06/09 (Sandrine MANZELLE, Bureau + joueuse + maman :
  // "Mon équipe" puis "Mes enfants" affichait tout vide, et vice versa) :
  // ce composant est réutilisé tel quel pour "Mon équipe" ET "Mes enfants"
  // (voir page.tsx, buildFamilyView) — l'initialisation paresseuse
  // ci-dessus ne s'exécute qu'au tout premier montage, jamais si les props
  // changent ensuite (React réutilisait la même instance en changeant
  // seulement `rsvpPlayers` d'un onglet à l'autre). `selectedPlayerId`
  // pointait alors vers un id de l'AUTRE onglet, absent de la nouvelle
  // liste : le filtre ci-dessous ne trouvait donc plus personne, vidant
  // tout l'écran sans le moindre message. Recalculé ici plutôt qu'un
  // useEffect (même principe que activeTeamIdResolved dans
  // child-results-tab.tsx) : si l'id sélectionné n'existe plus dans
  // rsvpPlayers, on retombe sur le premier de la liste au lieu de rester
  // bloqué sur une sélection fantôme.
  const resolvedSelectedPlayerId = rsvpPlayers.some((p) => p.id === selectedPlayerId)
    ? selectedPlayerId
    : (rsvpPlayers[0]?.id ?? null);
  const hasSeveralChildren = rsvpPlayers.length > 1;

  // Retour de Cindy du 10/11 ("dans le tableau de bord quand je clique sur
  // léonie, rien ne se passe... ça fait doublon avec les boutons équipe
  // plus bas") : ce sélecteur ne pilotait jamais la carte photo/équipe/
  // classement en haut du Tableau de bord (SpaceDashboardSummary, qui a
  // son propre sélecteur PAR ÉQUIPE, voir plus bas) -- seulement
  // FamilyAttendanceSummary/FamilyCotisationCard/PenalitesCard, rendues
  // bien plus bas sur ce même onglet. Extrait ici pour être rendu à CET
  // endroit précis sur "Tableau de bord" (juste au-dessus de ces 3
  // encarts) plutôt qu'en haut de page près de la photo, tout en restant
  // le contentHeader habituel (juste au-dessus du contenu actif) sur les
  // autres onglets (Calendrier, Mes Équipes...). Toujours la même règle du
  // 22/08 : jamais de vue combinée, un seul enfant affiché à la fois.
  // Retour de Cindy du 18/11 ("plusieurs enfants, que ce soit simple") :
  // un grand onglet par enfant -- photo, prénom, et son ou ses équipes juste
  // en dessous (plus d'étiquette "MES ENFANTS" ni d'encadré jaune des
  // équipes séparé). L'onglet choisi est en bleu marine.
  const childTeamLabel = (playerId: string) =>
    Array.from(
      new Set(
        sortTeamsByGroup(
          teamCards.filter((c) => c.playerId === playerId).map((c) => ({ ...c, name: c.teamName }))
        ).map((c) => c.teamName ?? "")
      )
    )
      .filter(Boolean)
      .join(" · ");
  const childSelector = hasSeveralChildren ? (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-2">
      {rsvpPlayers.map((p) => {
        const isActive = resolvedSelectedPlayerId === p.id;
        const color = avatarColor(p.id);
        const teams = childTeamLabel(p.id);
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => setSelectedPlayerId(p.id)}
            aria-pressed={isActive}
            className={`flex min-w-0 items-center gap-2.5 rounded-2xl border px-3 py-2 text-left transition-colors ${
              isActive
                ? "border-navy bg-navy text-white shadow-sm"
                : "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
            }`}
          >
            {p.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={p.avatarUrl}
                alt=""
                className={`h-9 w-9 shrink-0 rounded-full object-cover ${isActive ? "ring-2 ring-white/70" : ""}`}
              />
            ) : (
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white ${color} ${
                  isActive ? "ring-2 ring-white/70" : ""
                }`}
              >
                {p.name.charAt(0).toUpperCase()}
              </span>
            )}
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-sm font-semibold">{p.name}</span>
              {teams && (
                <span className={`truncate text-[11px] font-medium ${isActive ? "text-white/75" : "text-zinc-500"}`}>
                  {teams}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  ) : null;
  const visiblePlayers = useMemo(
    () =>
      resolvedSelectedPlayerId
        ? rsvpPlayers.filter((p) => p.id === resolvedSelectedPlayerId)
        : rsvpPlayers,
    [rsvpPlayers, resolvedSelectedPlayerId]
  );

  // Un événement concerne la famille s'il vise l'équipe d'un des enfants
  // affichés, tout le club (teamId et targetTeamIds tous deux null), ou
  // réserve l'événement à quelques équipes dont une correspond à un enfant
  // affiché (targetTeamIds, voir 20261012000000) — sans ce dernier cas, un
  // enfant sélectionné seul dans une famille à plusieurs enfants pouvait
  // encore voir un événement réservé à l'équipe d'un AUTRE de ses frères et
  // sœurs, teamId étant null dans les deux cas (club entier ou ciblé).
  const visibleTeamIds = useMemo(
    () => new Set(visiblePlayers.flatMap((p) => p.teamIds)),
    [visiblePlayers]
  );
  const visibleEvents = useMemo(
    () =>
      events.filter((e) => {
        if (e.teamId) return visibleTeamIds.has(e.teamId);
        if (e.targetTeamIds) return e.targetTeamIds.some((id) => visibleTeamIds.has(id));
        return true;
      }),
    [events, visibleTeamIds]
  );
  // Retour de Cindy du 05/09 (Basile : "Mes enfants" affichait SES PROPRES
  // équipes Séniors 1/M) : teamCards porte les équipes de TOUTE la famille
  // (parent inclus, voir page.tsx) -- ce composant n'en reçoit qu'un
  // sous-ensemble via rsvpPlayers ("Mon équipe" ou "Mes enfants"), jamais
  // filtré par appartenance avant ce jour. Sans ce filtre, le cas où
  // rsvpPlayers est vide (ici : les deux enfants de Basile sont déjà
  // couverts par "Équipes coachées", donc exclus d'ici -- règle existante,
  // pas nouvelle) faisait tomber `selectedPlayerId` à `null`, et l'ancien
  // repli "personne sélectionné -> tout montrer" affichait alors TOUTES les
  // équipes de la famille sans distinction, y compris celles du parent.
  // rsvpPlayerIds borne désormais teamCards à ce que CETTE instance
  // (Mon équipe ou Mes enfants) a vraiment le droit de montrer, avant même
  // de tenir compte d'une sélection précise.
  const rsvpPlayerIds = useMemo(() => new Set(rsvpPlayers.map((p) => p.id)), [rsvpPlayers]);
  const visibleTeamCards = useMemo(() => {
    const scoped = teamCards.filter((c) => rsvpPlayerIds.has(c.playerId));
    const cards = resolvedSelectedPlayerId
      ? scoped.filter((c) => c.playerId === resolvedSelectedPlayerId)
      : scoped;
    // Même ordre que côté coach : l'équipe mère avant ses déclinaisons.
    return sortTeamsByGroup(cards.map((c) => ({ ...c, name: c.teamName })));
  }, [teamCards, rsvpPlayerIds, resolvedSelectedPlayerId]);

  // Sélecteur d'équipe de la vue Résultats (voir calendar-view.tsx) : une
  // famille à plusieurs enfants sur des équipes différentes a exactement
  // le même besoin qu'un coach sur "Mes Équipes" — dédoublonné par
  // équipe, un enfant sur 2 équipes ou 2 enfants sur la même n'y
  // apparaissant qu'une fois.
  // Retour de Cindy du 11/09 ("équipe principale/secondaire") : fusionne
  // une équipe principale (ex. U13M) avec la ou les secondaires de la
  // famille dans le même groupe (U13M-1, U13M-2) en un seul onglet --
  // memberTeamIds porte alors les vraies équipes représentées (voir
  // calendar-view.tsx, matchesTeamFilter). Déjà prêt pour resultsTeams
  // (role "PLAYER" toujours, jamais "COACH" côté Famille), donc plus
  // besoin de re-mapper à chaque appel de CalendarView plus bas.
  const visibleResultsTeams = useMemo(() => {
    const byTeamId = new Map<string, { id: string; name: string | null; category: string | null }>();
    visibleTeamCards.forEach((c) => {
      if (!byTeamId.has(c.teamId)) {
        byTeamId.set(c.teamId, { id: c.teamId, name: c.teamName, category: c.category });
      }
    });
    return groupTeamsByPrimarySecondary(Array.from(byTeamId.values())).map(
      ({ primary, secondaries }) => ({
        id: primary.id,
        name: primary.name,
        category: primary.category,
        role: "PLAYER" as const,
        memberTeamIds:
          secondaries.length > 0 ? [primary.id, ...secondaries.map((s) => s.id)] : undefined,
      })
    );
  }, [visibleTeamCards]);

  // Retour de Cindy du 30/09 ("équipes sœurs", U13M-1↔U13M-2...) :
  // consultation seule des matchs officiels/amicaux de la déclinaison
  // sœur. clubTeams porte le catalogue complet du club (nouveau prop) --
  // aucune requête de plus ici, purement en mémoire.
  // Précisé par Cindy le 30/09 ("si sur calendrier aussi !") : d'abord
  // limité à Matchs officiels/Résultats, désormais utilisé aussi par le
  // Calendrier général ci-dessous (matchesVisibleEvents/matchesResultsTeams,
  // réutilisés tels quels -- visibleEvents/visibleResultsTeams restent
  // définis au-dessus pour FamilyAttendanceSummary, qui ne doit lui JAMAIS
  // compter un match sœur dans l'assiduité de la famille).
  const siblingTeamIds = useMemo(() => {
    const ownTeams = Array.from(visibleTeamIds)
      .map((id) => clubTeams.find((t) => t.id === id))
      .filter((t): t is AdminMemberTeam => Boolean(t));
    return Array.from(new Set(ownTeams.flatMap((t) => getSiblingTeamIds(t, clubTeams)))).filter(
      (id) => !visibleTeamIds.has(id)
    );
  }, [visibleTeamIds, clubTeams]);
  const matchesResultsTeams = useMemo(() => {
    const siblingResultsTeams = siblingTeamIds
      .map((id) => clubTeams.find((t) => t.id === id))
      .filter((t): t is AdminMemberTeam => Boolean(t))
      .map((t) => ({ id: t.id, name: t.name, category: t.category }));
    return [...visibleResultsTeams, ...siblingResultsTeams];
  }, [visibleResultsTeams, siblingTeamIds, clubTeams]);
  const matchesVisibleEvents = useMemo(() => {
    if (siblingTeamIds.length === 0) return visibleEvents;
    const siblingIdSet = new Set(siblingTeamIds);
    return events.filter((e) => {
      if (e.teamId) return visibleTeamIds.has(e.teamId) || siblingIdSet.has(e.teamId);
      if (e.targetTeamIds) return e.targetTeamIds.some((id) => visibleTeamIds.has(id));
      return true;
    });
  }, [events, visibleEvents, siblingTeamIds, visibleTeamIds]);

  const visiblePlayerIds = useMemo(() => visiblePlayers.map((p) => p.id), [visiblePlayers]);
  const visibleCotisations = useMemo(
    () => cotisations.filter((c) => c.playerId !== null && visiblePlayerIds.includes(c.playerId)),
    [cotisations, visiblePlayerIds]
  );
  const visiblePenalites = useMemo(
    () => penalites.filter((p) => visiblePlayerIds.includes(p.playerId)),
    [penalites, visiblePlayerIds]
  );
  // Un anniversaire ne reste affiché (puce du calendrier ET bloc
  // "Anniversaires de la semaine", tous deux dérivés de ce même tableau à
  // l'intérieur de CalendarView) que s'il appartient à une équipe de
  // l'enfant/des enfants actuellement sélectionnés — sinon, sélectionner
  // Raphaël montrerait quand même l'anniversaire d'une coéquipière de
  // Léonie.
  const visibleBirthdayMembers = useMemo(
    () => birthdayMembers.filter((m) => m.teamIds?.some((id) => visibleTeamIds.has(id))),
    [birthdayMembers, visibleTeamIds]
  );

  // Retour de Cindy du 07/09 ("une popup ... sur l'événement à venir afin
  // que les gens n'oublient pas de répondre") : pour CHAQUE enfant (tous,
  // pas seulement celui actuellement sélectionné par la pastille
  // ci-dessus -- rsvpPlayers au complet, pas visiblePlayers), son tout
  // prochain événement s'il n'a pas encore de réponse. "Mon équipe" et
  // "Mes enfants" utilisant tous deux ce composant (voir page.tsx,
  // buildFamilyView), ça couvre aussi un coach qui joue ailleurs -- sa
  // convocation personnelle (retirée de "Planning & Rôles" le 07/09) reste
  // ainsi rappelée ici, à sa vraie place. Fonction ordinaire (comme
  // pendingRequests dans family-attendance-requests.tsx) plutôt qu'un
  // useMemo : la lecture de l'heure courante doit rester hors du corps du
  // composant (règle react-hooks/purity).
  const pendingRsvpItems = computePendingRsvpItems(rsvpPlayers, events, rsvpStatusByKey);

  const sections: AdminSection[] = [
    {
      // Retour de Cindy du 13/09 ("le tableau de bord doit être le premier
      // onglet partout") : premier onglet désormais (admin-sidebar.tsx,
      // firstLeafKey(sections)) -- inverse le choix du 10/09 ("jamais
      // premier, toujours Calendrier"), qui ne tient plus une fois ce
      // même onglet devenu la vraie vue d'ensemble (résumé + prochain
      // événement complet), pas juste un tiroir de réglages secondaires.
      key: "dashboard",
      label: "Tableau de bord",
      icon: <LayoutDashboard className={iconClass} />,
      content: (
        <div className="flex flex-col gap-4">
          {/* Retour de Cindy du 11/11 ("boutique et sponsor en dessous et à
              côté le diaporama" + "même taille que les KPI en largeur") :
              voir admin-view.tsx pour le détail du correctif. */}
          <div className={MOBILE_ACTION_ROW_CLASSES}>
            <BoutiqueCard />
            <ExcluSponsorCard sponsors={sponsorDisplay} />
          </div>
          <div className={MOBILE_HIGHLIGHTS_WRAPPER_CLASSES}>
            <FeaturedHighlightsCard highlights={featuredHighlights} calendarSectionKey="planning" />
          </div>
          <div className={DESKTOP_ROW_CLASSES}>
            {/* Retour de Cindy du 11/11 ("boutique/sponsor s'agrandissent
                pour être toujours à hauteur du diaporama") : voir
                admin-view.tsx pour le détail. */}
            <div className="flex h-full flex-col gap-3">
              <div className="flex-1">
                <BoutiqueCard />
              </div>
              <div className="flex-1">
                <ExcluSponsorCard sponsors={sponsorDisplay} />
              </div>
            </div>
            <div className={DESKTOP_HIGHLIGHTS_SPAN_CLASSES}>
              <FeaturedHighlightsCard highlights={featuredHighlights} calendarSectionKey="planning" />
            </div>
          </div>

          {/* Retour de Cindy du 09/11 ("basculer le bandeau 'Cette semaine'
              dans le Tableau de bord, pas l'ajouter en plus") : même
              bandeau, même habillage que lorsqu'il vivait au-dessus des
              onglets (texte blanc/jaune conçu pour un fond marine, repris
              ici à l'identique) -- visible seulement ici désormais. */}
          {showHeaderWeekBanner && (
            <div className="rounded-2xl bg-gradient-to-br from-navy via-navy to-navy-dark px-4 py-4 shadow-md sm:px-6 sm:py-5">
              <WeekStripBanner events={headerWeekEvents} title="Ma semaine" />
            </div>
          )}

          {/* Retour de Cindy du 13/09 : résumé de cette équipe (ou de
              l'union des équipes des enfants affichés), en premier --
              canManagePhoto=false : envoyer la photo d'une équipe reste
              réservé au Bureau/coach (voir la policy du bucket
              team-photos), jamais à un parent ou un joueur. */}
          <SpaceDashboardSummary
            summary={dashboardSummary}
            canManagePhoto={false}
            weekEvents={headerWeekEvents}
          />

          {/* Retour de Cindy du 24/09 ("il serait pas mal que les parents
              ait le bilan d'assiduité de leurs enfants aussi... dans le
              tableau de bord") puis ("ma cotisation, mes pénalités dans le
              tableau de bord aussi") : les 3 encarts qui vivaient en pied de
              page de "Mon équipe"/"Mes enfants" (situation administrative)
              rejoignent ici la vraie vue d'ensemble de l'espace, plutôt
              qu'un onglet dédié au planning d'équipe. Cotisation juste sous
              le bilan de présence (retour de Cindy du 24/09).
              Retour de Cindy du 10/11 : le sélecteur d'enfant (childSelector,
              défini plus haut) vit maintenant juste ici -- seul endroit de
              cet onglet qu'il pilote réellement (jamais la carte photo/
              équipe/classement au-dessus, qui a son propre sélecteur par
              équipe). Absent du haut de page pour ne plus donner l'impression
              d'un doublon avec "Mes Équipes". */}
          <div className="flex flex-col gap-4 border-t border-zinc-100 pt-4">
            {childSelector}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <FamilyAttendanceSummary
                events={visibleEvents}
                players={visiblePlayers}
                rsvpStatusByKey={rsvpStatusByKey}
              />
              <FamilyCotisationCard cotisations={visibleCotisations} />
              <EventCotisationsCard cotisations={visibleCotisations} />
              <PenalitesCard
                title="Mes pénalités"
                penalites={visiblePenalites}
                showPlayerName={hasSeveralChildren}
                emptyLabel="Aucune pénalité."
              />
            </div>
          </div>

          {/* Retour de Cindy du 24/09 ("Accès enfant au dessus du calendrier
              UBAC") : les deux réglages restent groupés tout en bas. */}
          {showChildAccess && <ChildAccessManager />}
          <CalendarSubscribe />
        </div>
      ),
    },
    {
      key: "planning",
      // "Planning & Matchs" se faisait tronquer en "Planning & M..." dans
      // la barre du bas mobile (retour de Cindy du 2026-08-21) —
      // "Calendrier" tout court, comme dans les 3 autres espaces
      // (Bureau/Coach/Enfant), en plus d'être cohérent partout.
      // Retour du Bureau (09/11, relayé par Cindy) : "Calendrier général",
      // pour lever toute ambiguïté avec le bandeau "Cette semaine"
      // désormais aussi présent dans le Tableau de bord (voir plus haut).
      label: "Calendrier général",
      icon: <CalendarDays className={iconClass} />,
      content: (
        <div className="flex flex-col gap-4">
          {/* Carte "Prochaine convocation" retirée (retour de Cindy du
              2026-08-23, "on simplifie le visuel") : le calendrier
              ci-dessous, avec son panneau "Aujourd'hui" sous la grille,
              montre déjà le prochain rendez-vous — présences, itinéraire
              et rôles/covoiturage restent accessibles depuis sa propre
              carte, sans ce doublon en tête de page.
              Le bandeau "Cette semaine" (introduit dans la même passe)
              retiré à son tour (retour de Cindy du 2026-08-24, "pas
              necessaire") — CalendarView seul suffit. */}
          <CalendarView
            events={matchesVisibleEvents}
            rsvp={{ players: visiblePlayers, statusByKey: rsvpStatusByKey }}
            birthdayMembers={visibleBirthdayMembers}
            tasksByEventId={tasksByEventId}
            carpoolByEventId={carpoolByEventId}
            eventRoles={eventRoles}
            volunteerNeedsByEventId={volunteerNeedsByEventId}
            // Retour de Cindy du 10/09 (fusion Calendrier/Événements) :
            // manquait ici alors que "Événements" (retiré plus bas) l'avait
            // déjà -- une famille avec plusieurs enfants dans des équipes
            // différentes n'avait aucun filtre par équipe sur son
            // Calendrier, seulement sur "Événements".
            resultsTeams={matchesResultsTeams}
            celebrateWins
          />
          <SponsorsDisplay sponsors={sponsorDisplay} />
        </div>
      ),
    },
    {
      // Au pluriel si l'enfant sélectionné (ou l'ensemble des enfants,
      // sans sélection) joue dans plusieurs équipes — retour de Cindy du
      // 2026-08-22, même logique que "Équipe"/"Équipes" côté Coach.
      key: "teams",
      label: visibleTeamCards.length > 1 ? "Mes Équipes" : "Mon Équipe",
      icon: <Users className={iconClass} />,
      content: (
        <div className="flex flex-col gap-4">
          {visibleTeamCards.map((c) => (
            <FamilyTeamCard key={`${c.playerId}-${c.teamId}`} card={c} />
          ))}
          {visibleTeamCards.length === 0 && (
            <p className="text-sm text-zinc-500">Aucune équipe rattachée pour le moment.</p>
          )}
        </div>
      ),
    },
    // Retour de Cindy du 10/09 (fusion Calendrier/Événements) : l'onglet
    // "Événements" qui vivait ici est retiré -- son filtre par équipe
    // (resultsTeams) a été reporté sur "Calendrier" ci-dessus, sa carte
    // d'événement (renderEventCard) était déjà strictement identique à
    // celle de "Calendrier".
    {
      // Retour de Cindy du 2026-08-22 : "Matchs officiels" / "Résultats"
      // formaient un sous-menu à deux entrées, aligné sur Bureau/Coach.
      // Retour de Cindy du 29/10 ("Résultats n'a plus d'intérêt, Matchs
      // officiels montre déjà tout le calendrier + le Classement") :
      // "Résultats" retiré ; sans lui ce groupe n'avait plus qu'un seul
      // enfant, aplati ici en item direct plutôt que garder un sous-menu
      // à une seule entrée.
      key: "matches",
      // Retour du Bureau (09/11, relayé par Cindy) : "Championnat", même
      // contenu (tout le calendrier officiel + le Classement).
      label: "Championnat",
      icon: <Shield className={iconClass} />,
      content: (
        <CalendarView
          events={matchesVisibleEvents}
          rsvp={{ players: visiblePlayers, statusByKey: rsvpStatusByKey }}
          forcedView="officialMatches"
          resultsTeams={matchesResultsTeams}
          volunteerNeedsByEventId={volunteerNeedsByEventId}
          celebrateWins
        />
      ),
    },
    {
      // Retour de Cindy du 25/08 : Charte du Joueur + Charte du Parent +
      // Règlement Intérieur — ce sont les parents qui portent la
      // responsabilité légale pour un enfant mineur, voir club-documents.tsx.
      key: "documents",
      label: "Documents",
      icon: <ScrollText className={iconClass} />,
      content: (
        <DocumentsPanel
          documentIds={["charte-joueur", "charte-parent", "reglement-interieur"]}
          officialsTrombinoscopePath={officialsTrombinoscopePath ?? null}
        />
      ),
    },
    // Retour du Bureau (09/11, relayé par Cindy) : "Boutique en ligne"
    // quittait ici le menu -- elle vit désormais en carte dans l'onglet
    // "Tableau de bord" (voir BoutiqueCard, plus haut), aux côtés des
    // futures "Affiches".
    {
      // Tout à la fin du menu (retour de Cindy du 2026-08-22) — déplacé
      // depuis la bande bleue.
      key: "logout",
      label: "Déconnexion",
      icon: <LogOut className={iconClass} />,
      content: null,
      logoutAction: "supabase",
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PendingRsvpPopup
        items={pendingRsvpItems}
        renderActions={(item, onAnswered) => (
          <RsvpButtons
            eventId={item.event.id}
            playerId={item.id}
            currentStatus="PENDING"
            onStatusChange={(_, newStatus) => {
              if (newStatus !== "PENDING") onAnswered();
            }}
          />
        )}
      />

      {/* En tête de page et hors des onglets : une demande du coach doit
          se voir en ouvrant l'app, pas se découvrir en fouillant. */}
      <FamilyAttendanceRequests
        events={visibleEvents}
        players={visiblePlayers}
        statusByKey={rsvpStatusByKey}
      />

      <AdminSidebar
        sections={sections}
        // Retour de Cindy du 13/09 ("tableau de bord en position une mais
        // ouverture sur l'onglet 2 calendrier") : "Tableau de bord" reste
        // premier dans le menu (voir sections plus haut), mais l'app
        // continue de s'ouvrir sur "Calendrier" (key "planning").
        defaultActiveKey="planning"
        // Retour de Cindy du 2026-08-22 : le sélecteur d'enfant doit vivre
        // au-dessus du contenu de l'onglet actif (ex. juste au-dessus de
        // "Prochaine convocation" dans Calendrier), pas au-dessus de toute
        // la page ni du menu — même emplacement que les autres sélecteurs
        // pill de l'appli (TeamSelectorPills), via contentHeader plutôt
        // qu'un bloc affiché avant AdminSidebar.
        // Retour de Cindy du 10/11 : absent du Tableau de bord ("dashboard")
        // -- il y est rendu ailleurs, juste au-dessus des encarts qu'il
        // pilote réellement (voir childSelector, défini plus haut, et son
        // usage dans l'onglet "Tableau de bord" ci-dessus).
        contentHeader={(activeKey) => (activeKey === "dashboard" ? null : childSelector)}
      />
    </div>
  );
}
