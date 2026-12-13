"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  AlarmClock,
  AlertTriangle,
  Ban,
  CalendarDays,
  Cake,
  Check,
  Clock,
  Euro,
  Eye,
  ExternalLink,
  Info,
  LayoutGrid,
  List,
  Lock,
  MapPin,
  ListOrdered,
  Pencil,
  PartyPopper,
  Plus,
  RotateCcw,
  Sparkles,
  StickyNote,
  Users,
  Sun,
  Trash2,
  Trophy,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  RSVP_PILL_BASE,
  RSVP_PILL_CLASSES,
  RSVP_PILL_CLICKABLE,
  RSVP_PILL_OPEN,
  RsvpPillIcon,
  rsvpPillLabel,
  type RsvpPillVariant,
} from "./rsvp-pills";
import { formatAmount } from "./cotisation-shared";
import EmptyState from "./empty-state";
import FfbbRankingTable from "./ffbb-ranking-table";
import { FFBB_PHASE_1, FFBB_PHASE_2, normalizeFfbbPhase, type FfbbPhase } from "@/lib/ffbb-phase";
import { formatFirstName, formatLastName, sortByLastName } from "@/lib/names";
import { isExemptMatch, parseMatchTitle, resolveIsHome } from "@/lib/match-display";
import ExemptCard from "./exempt-card";
import { sortTeamsByGroup, teamLabel } from "@/lib/teams";
import OpponentDisplay from "./opponent-display";
import MatchVenue from "./match-venue";
import CreateEventForm from "./create-event-form";
import RsvpButtons from "./rsvp-buttons";
import EventCompanionsField from "./event-companions-field";
import CompanionsSummary from "./companions-summary";
import ItineraryButton from "./itinerary-button";
import MatchTasksPanel from "./match-tasks-panel";
import MatchScore from "./match-score";
import MatchEmarqueCode from "./match-emarque-code";
import { MatchSheetsLink } from "./match-sheets-context";
import { useTrainingsWindow } from "./trainings-window-context";
import ClubLoader from "./club-loader";
import ClubParticipants from "./club-participants";
import { isWholeClubEvent } from "@/lib/event-audience";
import TeamSelectorPills from "./team-selector-pills";
import { clearAbsenceReason } from "./absence-reason-field";
import WeekendStrip, {
  buildWeekendMatches,
  weekendWindow,
  type WeekendSourceEvent,
} from "./weekend-strip";
import MatchCountdown from "./match-countdown";
import BirthdayCelebration from "./birthday-celebration";
import { BirthdayCorner, DaySymbols, symbolFor, type DaySymbolItem } from "./day-symbols";
import TeamFilterDropdown from "./team-filter-dropdown";
import EventTypeFilterDropdown from "./event-type-filter-dropdown";
import { sendEventPush } from "./event-push";
import type { AdminUpcomingEvent } from "./page";
import {
  groupBirthdaysByMonthDay,
  upcomingBirthdays,
  type BirthdaySource,
} from "./birthdays";
import { shouldOfferCarpool, venueQuery } from "./salles";
import { schoolHolidayFor, toKey } from "@/lib/school-holidays";
import SalleBadge from "./salle-badge";
import {
  EVENT_TYPE_OPTIONS,
  formatEventTime,
  formatImpactTime,
  homeAwayLabel,
  isMatchType,
  isRedundantEventTitle,
  showsImpactTime,
  styleFor,
} from "./event-style";
import {
  rolesForEventType,
  type CarpoolOffer,
  type EventRoleType,
  type EventTasksState,
} from "./event-tasks";
import VolunteerNeedsPanel from "./volunteer-needs-panel";
import {
  ACCOMPAGNEMENT_ROLE_CODE,
  notifyNewVolunteerNeed,
  type VolunteerNeed,
} from "./event-volunteer-needs";
import { MATCH_OFFICIAL_ROLES, type MatchOfficialAssignment } from "./match-official-roles";
import MatchOfficialsPanel from "./match-officials-panel";
import ConfirmDialog from "./confirm-dialog";
import OrganisationCard from "./organisation-card";
import MatchResultCelebration from "@/components/match-result-celebration";
import type { FfbbRankingEntry } from "@/lib/ffbb";

const emptyEventTasks: EventTasksState = {};
const emptyVolunteerNeeds: VolunteerNeed[] = [];
const emptyMatchOfficials: MatchOfficialAssignment[] = [];
// Constante de module, comme les deux ci-dessus — retour d'audit du 28/08 :
// `carpoolByEventId[event.id] ?? []` recréait un tableau neuf à chaque
// rendu de CalendarView, ce qui redéclenchait l'effet de synchronisation
// de MatchTasksPanel (dépendance [initialCarpool]) et effaçait la
// proposition de covoiturage affichée de façon optimiste jusqu'au retour
// serveur suivant.
const emptyCarpool: CarpoolOffer[] = [];
// Repli avant que /api/event-organisation ait répondu (voir organisationData
// plus bas) -- constantes de module pour la même raison que les trois
// ci-dessus (référence stable, jamais recréée à chaque rendu).
const emptyOrganisationTasks: Record<string, EventTasksState> = {};
const emptyOrganisationCarpool: Record<string, CarpoolOffer[]> = {};
const emptyOrganisationNeeds: Record<string, VolunteerNeed[]> = {};
const emptyMatchOfficialRoles: Record<string, MatchOfficialAssignment[]> = {};

// Ré-exportés : beaucoup d'écrans les importent historiquement d'ici, et
// ce fichier reste le point d'entrée naturel du calendrier.
export {
  EVENT_TYPE_OPTIONS,
  formatEventTime,
  hasAlreadyStarted,
  homeAwayLabel,
  isMatchType,
  styleFor,
};

function pillLabel(event: AdminUpcomingEvent) {
  if (isMatchType(event.event_type)) {
    return parseMatchTitle(event.title).opponent;
  }
  return event.title ?? styleFor(event.event_type).label;
}

// Match officiel/amical à domicile (jamais tournoi, isMatchType les exclut
// déjà) -- extrait le 24/09 (retour de Cindy, filtre "Domicile seulement")
// des deux endroits qui le calculaient chacun de son côté (Organisation
// match à domicile, plus bas). resolveIsHome (lib/match-display.ts) retombe
// sur le titre puis, en dernier recours, sur la salle choisie -- la colonne
// events.is_home reste souvent null (matchs synchronisés FFBB).
function isHomeMatch(event: Pick<AdminUpcomingEvent, "event_type" | "title" | "isHome" | "salle">) {
  return isMatchType(event.event_type) && resolveIsHome(event) === true;
}

// Retour de Cindy du 30/10 ("filtre Match officiel domicile / extérieur
// séparé") : MATCH_HOME/MATCH_AWAY n'existent QUE dans "Filtrer par"
// (event-type-filter-dropdown.tsx) -- jamais une vraie valeur d'event_type
// en base, jamais proposées à la création d'un événement
// (EVENT_TYPE_OPTIONS, create-event-form.tsx, intact). Seul MATCH officiel
// est concerné (jamais amical, retour explicite de Cindy) -- gouverné par
// l'une des deux selon resolveIsHome, "MATCH" seul ne peut donc plus
// apparaître dans hiddenEventTypes à partir de maintenant. Un match dont
// domicile/extérieur est inconnu (resolveIsHome renvoie null, cas
// rarissime -- voir son commentaire) n'est jamais masqué par ce filtre :
// mieux vaut un événement non catégorisable encore visible que disparu
// sans explication.
function isHiddenByTypeFilter(
  event: Pick<AdminUpcomingEvent, "event_type" | "title" | "isHome" | "salle">,
  hiddenTypes: Set<string>
) {
  if (event.event_type === "MATCH") {
    const home = resolveIsHome(event);
    if (home === true) return hiddenTypes.has("MATCH_HOME");
    if (home === false) return hiddenTypes.has("MATCH_AWAY");
    return false;
  }
  return hiddenTypes.has(event.event_type ?? "OTHER");
}

// "Besoin non pourvu" (retour de Cindy du 24/09, "avoir les besoins en
// organisation en visuel sur le calendrier") : même prédicat que
// event-volunteer-needs.ts (notifyNewVolunteerNeed, unresolvedNeeds) pour
// les besoins bénévoles, + rôles officiels manquants sur les 8 fixes
// (match-official-roles.ts) -- jamais l'ancien catalogue Maillots/Table de
// marque (MatchTasksPanel), qui n'a plus de rôle actif en base (voir
// season-bilan-panel.tsx, même exclusion).
function hasUnmetOrganisationNeeds(
  needs: VolunteerNeed[],
  officialAssignments: MatchOfficialAssignment[]
) {
  const hasUnmetVolunteerNeed = needs.some((n) => n.requiredCount - n.signups.length > 0);
  const hasUnfilledOfficialRole = officialAssignments.length < MATCH_OFFICIAL_ROLES.length;
  return hasUnmetVolunteerNeed || hasUnfilledOfficialRole;
}

// Fonction ordinaire et non calcul en plein rendu : la lecture de l'heure
// courante reste hors du corps du composant.
function startOfTodayMs() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

// Fonction ordinaire, hors du corps d'un composant, même raison que
// startOfTodayMs ci-dessus (react-hooks/purity : Date.now() appelé en
// plein rendu est signalé, pas quand il vit dans un simple helper de
// module). Une victoire "fraîche" seulement (retour de Cindy du 26/08,
// confettis) — 5 jours couvre large une saisie de score en retard sans
// rester "périmé" jusqu'au week-end suivant.
// Nettoyage du 31/08 : ce comparateur était réécrit à trois endroits du
// fichier plutôt que partagé une seule fois.
function byStartTime(a: { start_time: string }, b: { start_time: string }) {
  return a.start_time.localeCompare(b.start_time);
}

function isRecentWin(event: { teamScore: number | null; opponentScore: number | null; start_time: string }) {
  return (
    event.teamScore !== null &&
    event.opponentScore !== null &&
    event.teamScore > event.opponentScore &&
    Date.now() - new Date(event.start_time).getTime() < 5 * 24 * 60 * 60 * 1000
  );
}

// Fonctions ordinaires, hors du corps du composant (même raison que
// startOfTodayMs/isRecentWin ci-dessus -- nettoyage du 19/10, lint
// react-hooks/purity) : un appel à Date.now() depuis un simple helper de
// module n'est jamais signalé, contrairement au même appel écrit en plein
// milieu de renderEventCard/renderResultCard. Toujours réévalué à chaque
// appel (jamais figé au chargement du module) -- le bug du 31/08
// (team-card.tsx : un onglet resté ouvert traitait un vieux match comme "à
// venir") ne peut pas revenir ici.
function isWithinReminderWindow(startTime: string) {
  const msUntilStart = new Date(startTime).getTime() - Date.now();
  return msUntilStart >= 0 && msUntilStart <= 7 * 24 * 60 * 60 * 1000;
}

function hasAlreadyStarted(startTime: string) {
  return new Date(startTime).getTime() < Date.now();
}

// Matches groupBirthdaysByMonthDay's "MM-DD" key format so a Date on the
// grid can be looked up regardless of year.
function monthDayKey(d: Date) {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${m}-${day}`;
}

function startOfWeekMonday(d: Date) {
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = date.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + diff);
  return date;
}

function buildMonthGrid(monthDate: Date): Date[] {
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const lastOfMonth = new Date(year, month + 1, 0);
  const gridStart = startOfWeekMonday(firstOfMonth);
  const lastWeekStart = startOfWeekMonday(lastOfMonth);
  const gridEnd = new Date(lastWeekStart);
  gridEnd.setDate(gridEnd.getDate() + 6);

  const days: Date[] = [];
  const cursor = new Date(gridStart);
  while (cursor <= gridEnd) {
    days.push(new Date(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

// Au-delà, les flèches du mois se débloquent même sans réponse (navigateToMonth).
const MONTH_LOAD_TIMEOUT_MS = 20_000;

const weekdayLabels = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];

export type CalendarTeamRef = {
  id: string;
  name: string | null;
  category: string | null;
};

export type CalendarRsvpPlayer = {
  id: string;
  name: string;
  teamIds: string[];
  // Photo mise en ligne par l'enfant lui-même (players.avatar_url, voir
  // ChildAvatarUpload) — optionnel : absent côté Coach (coachRsvpPlayers,
  // page.tsx, où seul un joueur/coach adulte apparaît, jamais un enfant).
  avatarUrl?: string | null;
};

// Module "Qui sera là ?" : repliée par défaut pour garder la carte
// compacte (une famille avec plusieurs enfants voit vite s'empiler
// beaucoup de cartes), un tap dévoile la liste nominative. Le nombre reste
// visible même repliée — c'est justement ce qui donne envie ou non de
// déplier. Composant à part (et non une fonction interne à
// renderEventCard) : lui seul a besoin d'un état local d'ouverture, et un
// Hook ne peut pas vivre dans une fonction appelée comme un simple
// callback de rendu.
// Audit du 29/10 ("rendre le code nickel") : PresentPlayersList/
// AbsentPlayersList/PendingPlayersList étaient trois composants quasi
// identiques (même état, même filtrage optimiste, même écriture sur
// rsvps -- seuls la couleur, le libellé et la destination du clic
// changeaient). Fusionnés ici en un seul composant interne paramétré par
// `variant`, avec un wrapper exporté par ancien nom pour ne RIEN changer
// côté appelants (DayEventCard/week-strip-banner.tsx, les 3 appels plus
// bas dans ce fichier) : mêmes props, mêmes noms, mêmes classes CSS,
// même comportement pixel pour pixel -- seule la façon dont c'est écrit
// une fois en interne change.
//
// Historique conservé : `players` arrive déjà scopé par l'appelant
// (page.tsx, ownTeamRoster/ownFamilyRoster), jamais l'effectif complet
// d'un événement multi-équipes. `hiddenIds` fait le retrait optimiste au
// clic (même esprit que rsvp-buttons.tsx) ; se réinitialise dès que
// `players` change de référence (bug du 27/10, "je reclique sur Raphaël,
// il ne s'affiche toujours pas absent" -- sans ce reset, un joueur sorti
// PUIS revenu dans la liste restait caché pour de bon). `onStatusChange`
// reste optionnel : sans lui (week-strip-banner.tsx), le retrait
// optimiste local reste le seul filet, comme avant.
type RsvpPlayersListVariant = "present" | "absent" | "pending";


type RsvpPlayersListPlayer = { id: string; firstName: string | null; lastName: string | null };

function RsvpPlayersList({
  variant,
  players,
  eventId,
  canManage = false,
  onStatusChange,
}: {
  variant: RsvpPlayersListVariant;
  players: RsvpPlayersListPlayer[];
  eventId?: string;
  canManage?: boolean;
  onStatusChange?: (player: RsvpPlayersListPlayer, previousStatus: string, newStatus: string) => void;
}) {
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [prevPlayers, setPrevPlayers] = useState(players);
  if (players !== prevPlayers) {
    setPrevPlayers(players);
    setHiddenIds(new Set());
  }
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Motifs d'absence (retour de Cindy du 13/11) : lus seulement quand la
  // liste des absents est dépliée (une requête pour tout l'événement),
  // jamais au chargement de la page. Les règles d'accès ne renvoient un
  // motif qu'au coach de l'équipe, au Bureau et à la famille du joueur --
  // un "i" n'apparaît donc que pour eux, et seulement si un motif existe.
  const absentIdsKey =
    variant === "absent" && eventId ? players.map((p) => p.id).sort().join(",") : "";
  const [reasons, setReasons] = useState<{ key: string; byPlayerId: Record<string, string> } | null>(null);
  const [openReasonId, setOpenReasonId] = useState<string | null>(null);
  useEffect(() => {
    if (!absentIdsKey || !eventId) return;
    let stale = false;
    createClient()
      .from("rsvp_absence_reasons")
      .select("player_id, reason")
      .eq("event_id", eventId)
      .in("player_id", absentIdsKey.split(","))
      .then(({ data }) => {
        if (stale || !data) return;
        setReasons({
          key: absentIdsKey,
          byPlayerId: Object.fromEntries(data.map((r) => [r.player_id as string, r.reason as string])),
        });
      });
    return () => {
      stale = true;
    };
  }, [absentIdsKey, eventId]);
  const reasonByPlayerId = reasons?.key === absentIdsKey ? reasons.byPlayerId : {};

  async function setStatus(p: RsvpPlayersListPlayer, previousStatus: string, newStatus: "PRESENT" | "ABSENT") {
    if (!eventId) return;
    // Optimiste avant l'écriture (même geste que rsvp-buttons.tsx) :
    // rollback des deux côtés si l'écriture échoue réellement.
    setHiddenIds((prev) => new Set(prev).add(p.id));
    onStatusChange?.(p, previousStatus, newStatus);
    setSavingId(p.id);
    setError(null);
    const supabase = createClient();
    const { error: writeError } = await supabase
      .from("rsvps")
      .upsert({ event_id: eventId, player_id: p.id, status: newStatus }, { onConflict: "event_id,player_id" });
    setSavingId(null);
    if (!writeError && newStatus === "PRESENT" && previousStatus === "ABSENT") {
      void clearAbsenceReason(eventId, p.id);
    }
    if (writeError) {
      setError(writeError.message);
      setHiddenIds((prev) => {
        const next = new Set(prev);
        next.delete(p.id);
        return next;
      });
      onStatusChange?.(p, newStatus, previousStatus);
    }
  }

  const visiblePlayers = players.filter((p) => !hiddenIds.has(p.id));
  if (visiblePlayers.length === 0) return null;

  const isPresent = variant === "present";

  return (
    <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap gap-1.5">
          {sortByLastName(visiblePlayers, (p) => p.lastName).map((p) => {
            // "en attente" n'a pas de statut de départ (retour de Cindy du
            // 27/10) -- deux petits boutons Présent/Absent par joueur, au
            // lieu d'un seul clic qui togglerait vers une destination
            // ambiguë comme pour present/absent ci-dessous.
            if (variant === "pending") {
              return canManage && eventId ? (
                <span
                  key={p.id}
                  className="inline-flex items-center gap-1 rounded-full bg-zinc-100 py-1 pl-2.5 pr-1 text-xs font-medium text-zinc-600"
                >
                  {formatFirstName(p.firstName)}{" "}
                  <span className="font-bold uppercase">{formatLastName(p.lastName)}</span>
                  <button
                    type="button"
                    disabled={savingId === p.id}
                    onClick={() => setStatus(p, "PENDING", "PRESENT")}
                    title="Marquer présent"
                    className="ml-0.5 flex h-4 w-4 items-center justify-center rounded-full text-status-success hover:bg-status-success/20 disabled:opacity-50"
                  >
                    <Check className="h-3 w-3 shrink-0" />
                  </button>
                  <button
                    type="button"
                    disabled={savingId === p.id}
                    onClick={() => setStatus(p, "PENDING", "ABSENT")}
                    title="Marquer absent"
                    className="flex h-4 w-4 items-center justify-center rounded-full text-status-urgent-dark hover:bg-status-urgent/20 disabled:opacity-50"
                  >
                    <X className="h-3 w-3 shrink-0" />
                  </button>
                </span>
              ) : (
                <span
                  key={p.id}
                  className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600"
                >
                  {formatFirstName(p.firstName)}{" "}
                  <span className="font-bold uppercase">{formatLastName(p.lastName)}</span>
                </span>
              );
            }

            const colorClass = isPresent
              ? "bg-status-success/10 text-status-success"
              : "bg-status-urgent/10 text-status-urgent-dark";
            const hoverClass = isPresent ? "hover:bg-status-success/20" : "hover:bg-status-urgent/20";

            const reason = !isPresent ? reasonByPlayerId[p.id] : undefined;
            const reasonButton = reason ? (
              <button
                type="button"
                onClick={() => setOpenReasonId((id) => (id === p.id ? null : p.id))}
                title="Voir le motif de l'absence"
                aria-label={`Motif de l'absence de ${formatFirstName(p.firstName)}`}
                aria-expanded={openReasonId === p.id}
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                  openReasonId === p.id
                    ? "border-status-urgent-dark bg-status-urgent-dark text-white"
                    : "border-status-urgent/40 bg-white text-status-urgent-dark hover:bg-status-urgent/10"
                }`}
              >
                <Info className="h-3 w-3" />
              </button>
            ) : null;

            if (reasonButton) {
              return (
                <span key={p.id} className="inline-flex items-center gap-1">
                  {canManage && eventId ? (
                    <button
                      type="button"
                      disabled={savingId === p.id}
                      onClick={() => setStatus(p, "ABSENT", "PRESENT")}
                      title="Marquer présent"
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-opacity disabled:opacity-50 ${colorClass} ${hoverClass}`}
                    >
                      {formatFirstName(p.firstName)}{" "}
                      <span className="font-bold uppercase">{formatLastName(p.lastName)}</span>
                    </button>
                  ) : (
                    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${colorClass}`}>
                      {formatFirstName(p.firstName)}{" "}
                      <span className="font-bold uppercase">{formatLastName(p.lastName)}</span>
                    </span>
                  )}
                  {reasonButton}
                </span>
              );
            }

            return canManage && eventId ? (
              <button
                key={p.id}
                type="button"
                disabled={savingId === p.id}
                onClick={() =>
                  setStatus(p, isPresent ? "PRESENT" : "ABSENT", isPresent ? "ABSENT" : "PRESENT")
                }
                title={isPresent ? "Marquer absent" : "Marquer présent"}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-opacity disabled:opacity-50 ${colorClass} ${hoverClass}`}
              >
                {formatFirstName(p.firstName)}{" "}
                <span className="font-bold uppercase">{formatLastName(p.lastName)}</span>
              </button>
            ) : (
              <span
                key={p.id}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${colorClass}`}
              >
                {formatFirstName(p.firstName)}{" "}
                <span className="font-bold uppercase">{formatLastName(p.lastName)}</span>
              </span>
            );
          })}
        </div>
      {openReasonId && reasonByPlayerId[openReasonId] && (
        <p className="rounded-xl bg-status-urgent/5 px-3 py-2 text-xs text-zinc-700">
          <span className="font-semibold">
            {(() => {
              const p = visiblePlayers.find((x) => x.id === openReasonId);
              return p ? `${formatFirstName(p.firstName)} ${formatLastName(p.lastName)}` : "";
            })()}
          </span>{" "}
          : {reasonByPlayerId[openReasonId]}
        </p>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

// Bloc présences d'une carte d'événement (audit visuel du 12/11) : les
// pastilles "8 présents · 2 absents · 1 en attente" sont cliquables et
// déplient la liste des noms correspondante, une à la fois. Remplace
// l'ancien affichage en double (pastilles + trois lignes dépliables
// "8 joueurs/joueuses présent(e)s..." répétant les mêmes chiffres).
// Exporté : même bloc sur le calendrier (renderEventCard) et sur les
// cartes du tableau de bord (week-strip-banner.tsx), jamais reconstruit.
// Les compteurs viennent de l'appelant (counts) : ils peuvent dépasser la
// liste nominative quand celle-ci est scopée (voir RsvpPlayersList) --
// une pastille sans nom à montrer reste alors un simple badge.
export function RsvpAttendance({
  counts,
  presentPlayers,
  absentPlayers,
  pendingPlayers,
  eventId,
  canManage = false,
  onStatusChange,
}: {
  counts: { present: number; late: number; absent: number; pending: number };
  presentPlayers: RsvpPlayersListPlayer[];
  absentPlayers: RsvpPlayersListPlayer[];
  pendingPlayers: RsvpPlayersListPlayer[];
  eventId?: string;
  canManage?: boolean;
  onStatusChange?: (player: RsvpPlayersListPlayer, previousStatus: string, newStatus: string) => void;
}) {
  const [openVariant, setOpenVariant] = useState<RsvpPlayersListVariant | null>(null);
  const playersByVariant: Record<RsvpPlayersListVariant, RsvpPlayersListPlayer[]> = {
    present: presentPlayers,
    absent: absentPlayers,
    pending: pendingPlayers,
  };
  const pills: { variant: RsvpPillVariant; count: number }[] = [
    { variant: "present", count: counts.present },
    ...(counts.late > 0 ? [{ variant: "late" as const, count: counts.late }] : []),
    { variant: "absent", count: counts.absent },
    { variant: "pending", count: counts.pending },
  ];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {pills.map(({ variant, count }) => {
          const names = variant === "late" ? [] : playersByVariant[variant];
          const content = (
            <>
              <RsvpPillIcon variant={variant} />
              {rsvpPillLabel(variant, count)}
            </>
          );
          if (variant === "late" || names.length === 0) {
            return (
              <span key={variant} className={`${RSVP_PILL_BASE} ${RSVP_PILL_CLASSES[variant]}`}>
                {content}
              </span>
            );
          }
          const isOpen = openVariant === variant;
          return (
            <button
              key={variant}
              type="button"
              aria-expanded={isOpen}
              onClick={() => setOpenVariant(isOpen ? null : variant)}
              className={`${RSVP_PILL_BASE} ${RSVP_PILL_CLASSES[variant]} ${RSVP_PILL_CLICKABLE} ${
                isOpen ? RSVP_PILL_OPEN : ""
              }`}
            >
              {content}
              {isOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          );
        })}
      </div>
      {openVariant && (
        <RsvpPlayersList
          variant={openVariant}
          players={playersByVariant[openVariant]}
          eventId={eventId}
          canManage={canManage}
          onStatusChange={onStatusChange}
        />
      )}
    </div>
  );
}

// Même principe que PresentPlayersList ci-dessus, en ambre plutôt qu'en
// émeraude pour ne jamais se confondre avec "Qui sera là ?" (retour de
// Cindy du 2026-08-25, "il faut que l'on comprenne le stage concerné") :
// qui est inscrit/concerné par le paiement, pas qui a répondu présent à
// CET événement précis — deux informations différentes, même sur la même
// carte.
function PaidParticipantsList({
  players,
}: {
  players: { id: string; firstName: string | null; lastName: string | null }[];
}) {
  const [open, setOpen] = useState(false);

  if (players.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5 border-t border-zinc-100 pt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 text-xs font-semibold text-zinc-600 transition-colors hover:text-zinc-900"
      >
        <Euro className="h-3.5 w-3.5 shrink-0 text-amber-600" />
        {players.length} {players.length > 1 ? "joueurs/joueuses concerné(e)s" : "joueur/joueuse concerné(e)"}
        {open ? (
          <ChevronUp className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        )}
      </button>
      {open && (
        <div className="flex flex-wrap gap-1.5">
          {sortByLastName(players, (p) => p.lastName).map((p) => (
            <span
              key={p.id}
              className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800"
            >
              {formatFirstName(p.firstName)}{" "}
              <span className="font-bold uppercase">{formatLastName(p.lastName)}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// Retour de Cindy du 29/10 ("je veux du propre") : sélecteur Phase 1/Phase 2,
// jusqu'ici dupliqué quasi à l'identique entre la carte Classement et la
// carte Matchs/Résultats (même markup, même logique de bouton actif) --
// un seul composant réutilisé aux deux endroits. Retour de Cindy du 06/11
// ("phase 1 pas le même responsive que phase 2") : l'ancien paramètre
// `selfStart` (appliqué seulement côté Classement) faisait justement
// diverger les deux rendus -- toujours aligné à gauche, sans condition,
// pour que les deux soient strictement identiques.
function PhaseToggle({
  phase,
  onChange,
}: {
  phase: FfbbPhase;
  onChange: (phase: FfbbPhase) => void;
}) {
  return (
    <div className="flex w-fit items-center gap-0.5 self-start rounded-full border border-zinc-200 bg-white p-0.5">
      {([FFBB_PHASE_1, FFBB_PHASE_2] as const).map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => onChange(p)}
          className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
            phase === p ? "bg-navy text-white" : "text-zinc-500 hover:bg-zinc-50"
          }`}
        >
          Phase {p}
        </button>
      ))}
    </div>
  );
}

export default function CalendarView({
  events,
  createTeams,
  rsvp,
  allowClubWide = false,
  birthdayMembers = [],
  eventRoles = [],
  selfPlayerId = null,
  forcedView,
  resultsTeamSelector = "pills",
  resultsTeams,
  celebrateWins = false,
  isBureau = false,
}: {
  events: AdminUpcomingEvent[];
  createTeams?: CalendarTeamRef[];
  rsvp?: {
    players: CalendarRsvpPlayer[];
    statusByKey: Record<string, string>;
  };
  allowClubWide?: boolean;
  // Retour de Cindy du 12/09 ("il faut que tout espace qui ne soit pas
  // bureau puisse avoir ce petit oeil") : createTeams/canManage ne
  // suffisaient pas à distinguer Bureau de Coach -- les deux le passent
  // (Bureau : toutes les équipes du club ; Coach : celles qu'il coache).
  // Seul le Bureau voit déjà TOUT le club par construction (bureau-
  // dashboard.tsx passe systématiquement createTeams = toutes les équipes)
  // -- lui seul n'a donc aucun intérêt au bouton "Matchs officiels du
  // club" (voir plus bas), jamais faux ailleurs (Coach/Famille : false par
  // défaut).
  isBureau?: boolean;
  birthdayMembers?: BirthdaySource[];
  // Retour de Cindy du 16/09 (chantier Suspense, "afficher le contenu
  // principal tout de suite") : ces trois props ne sont plus lues -- ce
  // composant va lui-même chercher tasks/carpool/besoins via
  // /api/event-organisation une fois affiché (voir organisationData
  // plus bas), au lieu d'attendre que l'appelant les ait déjà calculées
  // côté serveur avant de pouvoir montrer la première case du calendrier.
  // Laissées ici pour ne pas casser les appelants existants qui les
  // passent encore (admin-view.tsx, coach-view.tsx...) ; à retirer de ces
  // appelants une fois ce chantier étendu partout.
  tasksByEventId?: Record<string, EventTasksState>;
  carpoolByEventId?: Record<string, CarpoolOffer[]>;
  eventRoles?: EventRoleType[];
  volunteerNeedsByEventId?: Record<string, VolunteerNeed[]>;
  // La propre fiche joueur de qui consulte ce calendrier (coach qui joue
  // aussi dans une autre équipe) — jamais fourni côté Bureau/Famille.
  // Permet à un coach de répondre présent/absent pour LUI-MÊME sur un
  // événement d'une équipe qu'il ne coache pas, sans jamais lui montrer
  // le bouton de ses coéquipiers (voir rsvpVisiblePlayers plus bas).
  selfPlayerId?: string | null;
  // Utilisé par les onglets dédiés "Événements" / "Matchs & Résultats"
  // (sidebar Bureau/Coach/Parent) : verrouille la vue sur un
  // sous-ensemble filtré par type d'événement, cette page n'ayant plus
  // besoin de bascule Liste/Mois — celle-ci reste dans l'onglet Calendrier.
  // - "results" : matchs officiels + amicaux, avec score (Famille/Enfant,
  //   inchangé — jamais retouché par le découpage Bureau/Coach ci-dessous).
  // - "officialMatches" : uniquement les matchs officiels (type MATCH),
  //   joués ou non — planning ET résultats réunis (retour de Cindy du
  //   29/10 : l'onglet "Résultats" séparé, qui ne faisait que filtrer aux
  //   matchs déjà joués, a été retiré faute d'intérêt propre).
  // - "clubEvents" : tout le calendrier du club sauf les matchs officiels
  //   (entraînements, amicaux, tournois, événements club) en un seul fil.
  forcedView?: "results" | "officialMatches" | "clubEvents";
  // Sélecteur d'équipe façon "Mes Équipes" (voir coach-teams.tsx) : sans
  // lui, ces vues mélangeaient les événements de toutes les équipes dans
  // un seul fil, sans aucun moyen de s'y retrouver — vrai pour un coach
  // multi-équipes comme pour le Bureau qui voit tout le club. Omis
  // (undefined) là où une seule équipe est en jeu (le sélecteur ne
  // s'affiche de toute façon qu'à partir de deux équipes, voir
  // sortedResultsTeams.length > 1 plus bas).
  resultsTeams?: {
    id: string;
    name: string | null;
    category: string | null;
    role?: "COACH" | "PLAYER";
    // Retour de Cindy du 11/09 ("fusion des calendriers équipe
    // principale/secondaire") : un onglet "U13M" peut représenter
    // PLUSIEURS vraies équipes à la fois (U13M + U13M-1, voir
    // groupTeamsByPrimarySecondary dans lib/teams.ts) -- l'appelant
    // (coach-view.tsx, family-view.tsx...) construit déjà ce
    // regroupement, CalendarView n'a pas besoin de connaître la notion
    // de principale/secondaire, juste de filtrer sur cet ensemble
    // plutôt que sur `id` seul. Omis (undefined) pour une équipe qui ne
    // représente qu'elle-même -- matchesTeamFilter retombe alors sur
    // [id].
    memberTeamIds?: string[];
  }[];
  // "pills" (défaut) : une équipe active à la fois, façon "Mes Équipes"
  // (Coach). "dropdown" (retour de Cindy du 2026-08-22, "comme dans
  // l'onglet équipe du bureau") : case à cocher par équipe, plusieurs
  // équipes à la fois dans le même fil — réutilise TeamFilterDropdown,
  // déjà utilisé par team-manager.tsx (Bureau).
  resultsTeamSelector?: "pills" | "dropdown";
  // Confettis sur un match gagné (retour de Cindy du 26/08) — réservé à
  // l'équipe gagnante (Coach de cette équipe, Famille/Enfant des joueurs
  // concernés) : jamais côté Bureau, qui voit tous les matchs de toutes
  // les équipes et perdrait le côté personnel de la célébration. Ce
  // composant ne sait pas lui-même qui regarde — c'est à l'appelant
  // (coach-view.tsx, family-view.tsx : true ; admin-view.tsx : jamais
  // passé, donc false) de trancher.
  celebrateWins?: boolean;
}) {
  // Recalculés à chaque rendu (pas au chargement du module) : un onglet
  // Bureau laissé ouvert toute la nuit gardait sinon la pastille "jour
  // même" sur la veille jusqu'au rechargement complet de la page — le
  // rafraîchissement déclenché ailleurs par le temps réel (realtime-sync.tsx)
  // suffit maintenant à corriger l'affichage sans reload.
  // Copie locale affichée immédiatement à la création/modification/
  // suppression d'un événement, plutôt que d'attendre le rafraîchissement
  // temps réel (débounce ~0,8s + un aller-retour serveur complet qui
  // recharge tout le tableau de bord) — retour de Cindy du 2026-08-21 :
  // "7-8 secondes... c'est long" à la création comme à la suppression.
  // Même principe que volunteer-needs-panel.tsx/match-tasks-panel.tsx.
  //
  // Nettoyage du 19/10 (lint react-hooks/set-state-in-effect) : recopier
  // `events` dans `localEvents` via un effet déclenchait un rendu en
  // cascade (un rendu avec l'ancienne copie, puis un second juste après
  // avec la nouvelle). Schéma recommandé par React pour "ajuster un state
  // quand une prop change" : comparer pendant le rendu lui-même plutôt
  // qu'après coup dans un effet -- `prevEventsProp` ne sert qu'à détecter
  // ce changement, jamais lu ailleurs. Toutes les mises à jour optimistes
  // de `localEvents` ailleurs dans ce fichier (setLocalEvents(prev => ...))
  // restent inchangées.
  const [localEvents, setLocalEvents] = useState(events);
  const [prevEventsProp, setPrevEventsProp] = useState(events);
  // Retour de Cindy du 04/11 ("présence qui disparaît en changeant
  // d'enfant") : `events` change de référence non seulement après un vrai
  // rafraîchissement serveur, mais aussi dès qu'un appelant à plusieurs
  // enfants (family-view.tsx, matchesVisibleEvents) le refiltre pour un
  // autre enfant -- un simple changement de pastille écrasait alors
  // `localEvents` EN ENTIER avec cette version refiltrée mais toujours
  // aussi obsolète (le vrai rafraîchissement temps réel n'a pas forcément
  // eu le temps d'arriver), perdant la réponse de présence tout juste
  // donnée dès qu'on revenait sur cet enfant. Un événement du nouveau
  // tableau qui est EXACTEMENT le même objet que la dernière fois
  // (prevEventsById) n'a, par définition, subi aucun vrai rafraîchissement
  // serveur depuis -- on garde alors sa version locale (avec ses mises à
  // jour optimistes) plutôt que de la jeter. Un événement dont l'objet a
  // changé (vraie donnée serveur neuve, ex. un autre joueur qui répond) est
  // lui toujours repris tel quel.
  if (events !== prevEventsProp) {
    const prevEventsById = new Map(prevEventsProp.map((e) => [e.id, e]));
    const localById = new Map(localEvents.map((e) => [e.id, e]));
    setPrevEventsProp(events);
    setLocalEvents(
      events.map((e) => (prevEventsById.get(e.id) === e ? (localById.get(e.id) ?? e) : e))
    );
  }

  // Retour de Cindy du 16/09 (chantier Suspense, "afficher le contenu
  // principal tout de suite, tasks/carpool/besoins d'organisation après
  // coup") : ce calendrier affichait jusqu'ici les cases/titres/horaires
  // seulement une fois que le serveur avait fini de calculer ces trois
  // données pour TOUS les événements affichés -- exactement ce qui
  // bloquait toute la page pendant les pics de charge partagée. Ce
  // composant les redemande maintenant lui-même, une fois déjà affiché,
  // via /api/event-organisation (même fonctions, même client authentifié
  // donc mêmes règles RLS que ce que page.tsx calculait avant). null =
  // en cours de chargement (voir les skeletons plus bas) ; un objet vide
  // par défaut pour ne jamais planter un accès direct type
  // tasksByEventId[event.id].
  const organisationEventIds = useMemo(() => localEvents.map((e) => e.id), [localEvents]);
  // Clé stable (pas le tableau lui-même, qui change de référence à chaque
  // mise à jour optimiste présent/absent) : ne redéclenche l'appel que
  // quand l'ENSEMBLE des événements affichés change réellement (nouveau
  // mois, création/suppression), jamais sur un simple clic présent/absent.
  const organisationEventIdsKey = useMemo(
    () => [...organisationEventIds].sort().join(","),
    [organisationEventIds]
  );
  // Nettoyage du 19/10 (lint react-hooks/set-state-in-effect) : `forKey`
  // remplace l'ancien "vider puis remplir" (setOrganisationData(null) au
  // début de l'effet, juste pour forcer l'affichage "chargement…" le temps
  // de la requête). Même principe que ffbbRanking un peu plus bas :
  // organisationLoading se déduit en comparant `forKey` à la clé actuelle,
  // plus besoin d'un aller-retour par état "vide" intermédiaire -- dès que
  // organisationEventIdsKey change, la comparaison devient fausse DANS LE
  // MÊME rendu (pas besoin d'attendre l'effet), donc aucune donnée de
  // l'ancienne clé ne s'affiche jamais, pas même une fraction de seconde.
  const [organisationData, setOrganisationData] = useState<{
    forKey: string;
    tasksByEventId: Record<string, EventTasksState>;
    carpoolByEventId: Record<string, CarpoolOffer[]>;
    volunteerNeedsByEventId: Record<string, VolunteerNeed[]>;
    matchOfficialRolesByEventId: Record<string, MatchOfficialAssignment[]>;
  } | null>(null);
  useEffect(() => {
    // Rien à charger -- pas la peine d'appeler l'API pour renvoyer trois
    // objets vides (voir organisationLoading/tasksByEventId plus bas, qui
    // court-circuitent déjà ce cas sans attendre organisationData).
    if (organisationEventIds.length === 0) return;
    let cancelled = false;
    fetch("/api/event-organisation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventIds: organisationEventIds }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setOrganisationData({ forKey: organisationEventIdsKey, ...data });
        }
      })
      .catch(() => {
        // Best-effort (retour hors-ligne, etc.) : reste en chargement plutôt
        // que d'afficher des données fausses -- jamais rencontré en pratique,
        // le calendrier lui-même vient déjà de charger avec succès.
      });
    return () => {
      cancelled = true;
    };
    // organisationEventIdsKey (pas organisationEventIds) : voir le commentaire
    // au-dessus de ce tableau.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organisationEventIdsKey]);
  const isOrganisationDataCurrent = organisationData?.forKey === organisationEventIdsKey;
  const tasksByEventId = isOrganisationDataCurrent
    ? organisationData.tasksByEventId
    : emptyOrganisationTasks;
  const carpoolByEventId = isOrganisationDataCurrent
    ? organisationData.carpoolByEventId
    : emptyOrganisationCarpool;
  const volunteerNeedsByEventId = isOrganisationDataCurrent
    ? organisationData.volunteerNeedsByEventId
    : emptyOrganisationNeeds;
  const matchOfficialRolesByEventId = isOrganisationDataCurrent
    ? organisationData.matchOfficialRolesByEventId
    : emptyMatchOfficialRoles;
  const organisationLoading = organisationEventIds.length > 0 && !isOrganisationDataCurrent;

  // "Besoins d'organisation en visuel sur le calendrier" (retour de Cindy
  // du 24/09) : un match à domicile dont il manque au moins un bénévole ou
  // un rôle officiel -- réutilise organisationData déjà chargé plus haut,
  // aucune requête de plus. false tant que organisationLoading (on ne sait
  // pas encore), jamais un faux "tout est pourvu" pendant le chargement.
  function needsOrganizing(e: AdminUpcomingEvent) {
    // Rien à organiser sur un match exempt ou annulé (07/12).
    if (e.cancelledAt || isExemptMatch(e.event_type, e.title)) return false;
    // Match d'une autre équipe via "Matchs officiels du club" (13/11) :
    // seuls ses rôles d'Organisation match à domicile comptent.
    if (e.readOnlyExternal && !e.volunteeringOpen && e.officialsVolunteeringOpen) {
      if (!clubOfficialsByEventId || !isHomeMatch(e) || e.cancelledAt) return false;
      return hasUnmetOrganisationNeeds(emptyVolunteerNeeds, clubOfficialsByEventId[e.id] ?? emptyMatchOfficials);
    }
    if (organisationLoading || !isHomeMatch(e)) return false;
    return hasUnmetOrganisationNeeds(
      volunteerNeedsByEventId[e.id] ?? emptyVolunteerNeeds,
      matchOfficialRolesByEventId[e.id] ?? emptyMatchOfficials
    );
  }

  // Retour de Cindy du 29/08 ("le délai pour afficher '1 présent' est trop
  // long") : rsvpCounts/presentPlayers sont des champs calculés côté
  // serveur, embarqués dans `event` — jusqu'ici seul le rafraîchissement
  // temps réel (realtime-sync.tsx, débounce ~0,8s + un aller-retour serveur
  // complet) les mettait à jour, alors que le bouton Présent/Absent
  // lui-même répond déjà instantanément (affichage optimiste, voir
  // rsvp-buttons.tsx). Répercute ici, dans la même copie locale que
  // localEvents, le même geste optimiste pour ces deux compteurs — le
  // prochain rafraîchissement temps réel écrasera cette approximation par
  // la vraie valeur serveur de toute façon.
  function setLocalCompanions(eventId: string, playerIds: string[], value: number) {
    setLocalEvents((prev) =>
      prev.map((e) =>
        e.id !== eventId
          ? e
          : {
              ...e,
              companionsByPlayerId: {
                ...(e.companionsByPlayerId ?? {}),
                ...Object.fromEntries(playerIds.map((id) => [id, value])),
              },
            }
      )
    );
  }

  function updateLocalRsvpStatus(
    eventId: string,
    playerId: string,
    playerName: string,
    previousStatus: string,
    newStatus: string,
    // Retour de Cindy du 27/10 ("c'est long... il ne s'affiche toujours
    // pas") : le coach qui clique un nom dans Présents/Absents/En attente
    // connaît déjà le nom complet du joueur cliqué (il vient de la liste
    // affichée) -- contrairement à l'appel self-RSVP ci-dessous
    // (selfName, prénom seul), qui n'a jamais eu ce besoin. Optionnel pour
    // ne rien changer aux appels existants.
    playerLastName?: string | null
  ) {
    if (previousStatus === newStatus) return;
    setLocalEvents((prev) =>
      prev.map((e) => {
        if (e.id !== eventId) return e;
        const player = { id: playerId, firstName: playerName, lastName: playerLastName ?? null };
        // Retour de Cindy du 27/10 : avant, seul presentPlayers était tenu à
        // jour ici -- un clic "Absent" (depuis Présents ou En attente)
        // laissait le joueur visible nulle part jusqu'au rafraîchissement
        // temps réel (~0,8s + un aller-retour serveur complet, ressenti
        // comme "ça ne s'affiche toujours pas"). Les trois listes sont
        // maintenant tenues en symétrie : retiré de partout, puis réinséré
        // dans la seule liste qui correspond au nouveau statut.
        const removeFrom = (list: typeof e.presentPlayers) =>
          list ? list.filter((p) => p.id !== playerId) : list;
        const addTo = (list: typeof e.presentPlayers) =>
          list && !list.some((p) => p.id === playerId) ? [...list, player] : list;
        let presentPlayers = removeFrom(e.presentPlayers);
        let absentPlayers = removeFrom(e.absentPlayers);
        let pendingPlayers = removeFrom(e.pendingPlayers);
        if (newStatus === "PRESENT") presentPlayers = addTo(presentPlayers);
        else if (newStatus === "ABSENT") absentPlayers = addTo(absentPlayers);
        else if (newStatus === "PENDING") pendingPlayers = addTo(pendingPlayers);

        // Bug constaté en direct le 27/10 : un badge "X absents" qui ne
        // correspondait plus au contenu réel de la liste dépliée. Cause :
        // le badge était calculé par delta (+1/-1 à chaque appel), qui
        // suppose que `previousStatus` reflète encore la vérité AU MOMENT
        // où cet appel s'exécute -- faux dès que deux actions rapprochées
        // sur le même joueur se chevauchent (ex. le rollback d'une
        // écriture échouée qui arrive après un second clic déjà parti dans
        // l'autre sens). Recalculer le badge depuis la longueur réelle des
        // listes ci-dessus, plutôt qu'accumuler un delta, garantit que
        // badge et liste restent TOUJOURS cohérents entre eux, quel que
        // soit l'ordre d'arrivée des réponses réseau. `late` reste en
        // delta : aucun tableau nominatif équivalent n'existe pour lui (ce
        // n'est jamais une destination choisie depuis ces boutons, voir
        // rsvp-control.tsx), donc rien à désynchroniser dans la pratique.
        let late = e.rsvpCounts.late;
        if (previousStatus === "LATE") late = Math.max(0, late - 1);
        if (newStatus === "LATE") late += 1;
        const rsvpCounts = {
          late,
          present: presentPlayers?.length ?? e.rsvpCounts.present,
          absent: absentPlayers?.length ?? e.rsvpCounts.absent,
          pending: pendingPlayers?.length ?? e.rsvpCounts.pending,
        };
        // Accompagnants (test du 19/11 sur la démo) : repasser "Absent"
        // remet le nombre à 0 en base -- reflété tout de suite ici aussi,
        // sinon un retour à "Présent" repartait de l'ancien nombre.
        const familyIds = new Set(e.companionsFamilyIds ?? []);
        const familyValue = familyIds.has(playerId)
          ? Math.max(
              0,
              ...(e.presentPlayers ?? [])
                .filter((p) => p.id !== playerId && familyIds.has(p.id))
                .map((p) => e.companionsByPlayerId?.[p.id] ?? 0)
            )
          : 0;
        const companionsByPlayerId = !e.askCompanions
          ? e.companionsByPlayerId
          : {
              ...(e.companionsByPlayerId ?? {}),
              [playerId]: newStatus === "PRESENT" ? familyValue : 0,
            };
        return { ...e, rsvpCounts, presentPlayers, absentPlayers, pendingPlayers, companionsByPlayerId };
      })
    );
  }

  // Même geste optimiste que updateLocalRsvpStatus ci-dessus, pour la
  // saisie du score (match-score.tsx) : sans lui, l'affichage du score ET
  // les confettis (qui lisent event.teamScore/opponentScore du même
  // localEvents) attendaient tous les deux le rafraîchissement temps réel.
  function updateLocalEventScore(eventId: string, teamScore: number, opponentScore: number) {
    setLocalEvents((prev) =>
      prev.map((e) => (e.id === eventId ? { ...e, teamScore, opponentScore } : e))
    );
  }

  // Même geste optimiste que ci-dessus, pour la saisie du code e-Marque
  // (match-emarque-code.tsx, retour du comptable de Cindy du 30/10).
  function updateLocalEventEmarqueCode(eventId: string, emarqueCode: string | null) {
    setLocalEvents((prev) => prev.map((e) => (e.id === eventId ? { ...e, emarqueCode } : e)));
  }

  const today = new Date();
  const todayKey = toKey(today);
  const router = useRouter();
  const searchParams = useSearchParams();
  // Retour de Cindy du 05/09 ("le calendrier ralentit tout") : les
  // entraînements récurrents affichés dans la grille ne sont plus chargés
  // sur toute la saison, seulement autour du mois demandé par ?month=...
  // (voir page.tsx, trainingsWindowStart/End) -- ce composant part donc du
  // mois que le serveur a déjà résolu, plutôt que "aujourd'hui" par défaut,
  // pour ne jamais afficher un mois différent de celui réellement chargé.
  const monthParam = searchParams.get("month");
  const initialViewMonth =
    monthParam && /^\d{4}-\d{2}$/.test(monthParam)
      ? new Date(Number(monthParam.slice(0, 4)), Number(monthParam.slice(5, 7)) - 1, 1)
      : today;
  const [viewMonth, setViewMonth] = useState<Date>(initialViewMonth);
  // ?day=YYYY-MM-DD (retour de Cindy du 18/11, "au clic sur l'affiche
  // Noël, j'atterris sur décembre mais pas sur la bonne date") : un lien
  // vers un événement précis (affiche "Événements à la une") ouvre
  // directement ce jour-là dans la grille, puis fait défiler jusqu'au
  // détail du jour.
  const dayParam = searchParams.get("day");
  const initialSelectedDate =
    dayParam && /^\d{4}-\d{2}-\d{2}$/.test(dayParam)
      ? new Date(Number(dayParam.slice(0, 4)), Number(dayParam.slice(5, 7)) - 1, Number(dayParam.slice(8, 10)))
      : today;
  const [selectedDate, setSelectedDate] = useState<Date>(initialSelectedDate);
  // Calendrier déjà affiché quand le lien est suivi (simple changement
  // d'adresse) : on se cale aussi sur le nouveau ?day= -- ajusté pendant le
  // rendu (même schéma que rsvp-buttons.tsx), jamais dans un effet.
  const [prevDayParam, setPrevDayParam] = useState(dayParam);
  if (dayParam !== prevDayParam) {
    setPrevDayParam(dayParam);
    if (dayParam && /^\d{4}-\d{2}-\d{2}$/.test(dayParam)) {
      setSelectedDate(initialSelectedDate);
      setViewMonth(new Date(initialSelectedDate.getFullYear(), initialSelectedDate.getMonth(), 1));
    }
  }
  useEffect(() => {
    if (!dayParam) return;
    const frame = requestAnimationFrame(() =>
      document.getElementById("calendar-day-detail")?.scrollIntoView({ behavior: "smooth", block: "start" })
    );
    return () => cancelAnimationFrame(frame);
  }, [dayParam]);
  // Calendrier "fun" (retour de Cindy du 13/11) : sens du dernier changement
  // de mois (la grille glisse depuis la droite ou la gauche), heure du
  // téléphone pour la ligne "Maintenant" du jour (lue seulement après
  // montage, jamais au rendu serveur, puis chaque minute), et point de
  // départ du doigt pour changer de mois en glissant.
  const [slideDir, setSlideDir] = useState(0);
  const [nowMs, setNowMs] = useState<number | null>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setNowMs(Date.now()));
    const interval = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(interval);
    };
  }, []);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  // Retour de Cindy/Sandrine Manzelle du 2026-08-24 : "les entraînements
  // polluent le calendrier" — un cumul Bureau + joueuse + parent voit tout
  // empilé, et les entraînements (2-3 par semaine et par équipe) noient
  // les événements plus rares. Remplacé le 10/09 (retour de Cindy) par un
  // filtre par type plus général ("Filtrer par type", voir hiddenEventTypes
  // ci-dessous) : filtre la grille du mois, le panneau du jour et la liste
  // Événements en même temps (voir visibleEvents plus bas), jamais
  // localEvents lui-même (les formulaires d'édition en ont besoin en
  // entier).
  //
  // Stocke les types MASQUÉS (pas les affichés) : un Set vide veut dire
  // "tout affiché", cohérent avec profiles.calendar_hidden_event_types
  // (colonne ajoutée le 10/09) qui stocke la même chose. Chargé une fois
  // au montage puis ré-écrit à chaque case cochée/décochée -- retrouvé à
  // la prochaine connexion, sur n'importe quel appareil (retour de Cindy :
  // "pas juste en local dans le navigateur"), pas juste dans CE
  // navigateur. Même schéma que calendar-subscribe.tsx (auth.getUser() +
  // repli silencieux sur un raté réseau plutôt qu'un blocage).
  const [hiddenEventTypes, setHiddenEventTypes] = useState<Set<string>>(new Set());

  // Retour du Bureau (réunion, relayée par Cindy du 04/11) : "le plus de
  // cartes visibles en un clin d'œil" -- une carte Bureau n'affiche que
  // l'essentiel (badges/titre/score/date/lieu) par défaut, le reste
  // (présences, bloc Organisation) passe derrière "Voir plus de détails"
  // (même patron que expandedIds/toggleExpanded, buvette-manager.tsx).
  // Jamais lu côté Coach/Famille (toujours allowClubWide === false là-bas),
  // et jamais persisté : repliée par défaut à chaque chargement de page.
  const [expandedEventIds, setExpandedEventIds] = useState<Set<string>>(new Set());
  function toggleEventExpanded(id: string) {
    setExpandedEventIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const userIdRef = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const supabase = createClient();
        const { data: userData } = await supabase.auth.getUser();
        if (!userData.user) return;
        userIdRef.current = userData.user.id;
        const { data } = await supabase
          .from("profiles")
          .select("calendar_hidden_event_types")
          .eq("id", userData.user.id)
          .maybeSingle();
        const stored = data?.calendar_hidden_event_types as string[] | null;
        if (!cancelled && stored && stored.length > 0) {
          setHiddenEventTypes(new Set(stored));
        }
      } catch {
        // Un raté réseau garde simplement "tout affiché" (l'état initial) —
        // jamais bloqué en attente, jamais d'erreur visible pour un simple
        // réglage d'affichage.
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  function updateHiddenEventTypes(next: Set<string>) {
    setHiddenEventTypes(next);
    const userId = userIdRef.current;
    if (!userId) return;
    const supabase = createClient();
    supabase
      .from("profiles")
      .update({ calendar_hidden_event_types: Array.from(next) })
      .eq("id", userId)
      .then(({ error }) => {
        if (error) {
          console.error("[CalendarView] sauvegarde du filtre par type échouée:", error);
        }
      });
  }
  // Retour de Cindy du 12/09 ("Matchs officiels du club") : masqué par
  // défaut (showClubMatches=false) -- un adhérent/parent ne voit alors que
  // son propre calendrier, inchangé. Chargé UNE SEULE FOIS au premier clic
  // (clubMatches reste `null` tant que rien n'a encore été demandé), pas à
  // chaque montage : cette liste n'intéresse qu'une minorité de visites
  // ("venir encourager une autre équipe"), pas la peine d'alourdir le
  // chargement normal du calendrier pour ça. Un second clic masque de
  // nouveau sans tout recharger (clubMatches reste en mémoire).
  const [showClubMatches, setShowClubMatches] = useState(false);
  const [clubMatches, setClubMatches] = useState<AdminUpcomingEvent[] | null>(null);
  const [loadingClubMatches, setLoadingClubMatches] = useState(false);

  async function toggleClubMatches() {
    if (showClubMatches) {
      setShowClubMatches(false);
      return;
    }
    setShowClubMatches(true);
    if (clubMatches !== null || loadingClubMatches) return;
    setLoadingClubMatches(true);
    const supabase = createClient();
    // Fenêtre alignée sur celle du reste du tableau de bord (page.tsx,
    // eventsWindowStart) : 6 mois en arrière + tout l'avenir, largement
    // suffisant pour "venir encourager" une équipe du club. Un match d'une
    // autre équipe n'est jamais modifiable depuis ici (RLS événements :
    // seuls l'équipe elle-même/son coach/le Bureau peuvent écrire) --
    // cette lecture élargie est le seul changement, purement en
    // consultation.
    const windowStart = new Date(Date.now() - 183 * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from("events")
      .select(
        "id, title, event_type, is_home, location, salle, away_venue_address, start_time, end_time, impact_time, ffbb_phase, series_id, notes, team_score, opponent_score, emarque_code, cancelled_at, cancelled_reason, team_id, teams(name, is_demo)"
      )
      .eq("event_type", "MATCH")
      .gte("start_time", windowStart)
      .order("start_time", { ascending: true });
    setLoadingClubMatches(false);
    if (error) {
      console.error("[CalendarView] chargement des matchs officiels du club échoué:", error);
      setClubMatches([]);
      return;
    }
    // Équipes démo (retour de Cindy du 18/11, "tout ce qui concerne la
    // démo, non visible") : jamais dans "Tout le club". Le compte démo voit
    // quand même les matchs de SON équipe démo, qui arrivent par son propre
    // calendrier, pas par cette liste.
    setClubMatches(
      (data ?? [])
        .filter((e) => !(e.teams as unknown as { is_demo: boolean | null } | null)?.is_demo)
        // Exempt d'une autre équipe (07/12) : pas de match à aller encourager.
        .filter((e) => !isExemptMatch(e.event_type, e.title))
        .map((e) => {
        const team = e.teams as unknown as { name: string | null } | null;
        return {
          id: e.id,
          title: e.title,
          event_type: e.event_type,
          isHome: e.is_home,
          attendanceRequestedAt: null,
          teamScore: e.team_score,
          opponentScore: e.opponent_score,
          emarqueCode: e.emarque_code,
          cancelledAt: e.cancelled_at,
          cancelledReason: e.cancelled_reason,
          location: e.location,
          salle: e.salle,
          awayVenueAddress: e.away_venue_address,
          start_time: e.start_time,
          end_time: e.end_time,
          impactTime: e.impact_time,
          ffbbPhase: e.ffbb_phase,
          seriesId: e.series_id,
          notes: e.notes,
          isPaid: false,
          collecteId: null,
          paidAmount: null,
          paymentLink: null,
          paidParticipants: [],
          teamId: e.team_id,
          targetTeamIds: null,
          targetProfileIds: null,
          targetProfileNotes: null,
          // Toujours un MATCH ici (voir le .eq plus haut) -- jamais une
          // Réunion, restrictedAudience ne s'applique donc jamais.
          restrictedAudience: null,
          // Toujours un MATCH ici -- openToClubHelpers ne concerne que les
          // entraînements.
          openToClubHelpers: false,
          teamName: team?.name ?? "Équipe",
          rsvpCounts: { present: 0, absent: 0, late: 0, pending: 0 },
          presentPlayers: [],
          absentPlayers: [],
          // Retour de Cindy du 12/09 : jamais construit ailleurs -- distingue
          // ce match "juste pour regarder" d'un vrai événement du viewer, pour
          // masquer la boîte Organisation (voir renderEventCard, hasTasks est
          // basé sur le TYPE d'événement, pas sur qui y est inscrit -- sans ce
          // marqueur elle s'afficherait quand même, vide et inutilisable).
          readOnlyExternal: true,
          // Retour de Cindy du 13/11 : "je me propose" pour l'Organisation
          // match à domicile uniquement (voir officialsVolunteeringOpen,
          // page.tsx).
          officialsVolunteeringOpen: true,
        };
      })
    );
  }

  // Rôles "Organisation match à domicile" des matchs du club affichés
  // (13/11) : chargés à part, une seule fois par liste de matchs, et
  // seulement pour les matchs à domicile à venir non annulés -- jamais pour
  // tout le club en permanence.
  // Calcul simple à chaque rendu (quelques dizaines de matchs au plus) :
  // seule la clé texte ci-dessous déclenche le chargement.
  const clubHomeMatchIds =
    showClubMatches && clubMatches
      ? clubMatches
          .filter((e) => !e.cancelledAt && isHomeMatch(e) && new Date(e.start_time) > today)
          .map((e) => e.id)
      : [];
  const clubHomeMatchIdsKey = clubHomeMatchIds.join(",");
  const [clubOfficials, setClubOfficials] = useState<{
    forKey: string;
    byEventId: Record<string, MatchOfficialAssignment[]>;
  } | null>(null);
  useEffect(() => {
    if (clubHomeMatchIds.length === 0) return;
    let cancelled = false;
    fetch("/api/event-organisation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventIds: clubHomeMatchIds }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setClubOfficials({ forKey: clubHomeMatchIdsKey, byEventId: data.matchOfficialRolesByEventId ?? {} });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // clubHomeMatchIdsKey : même principe que organisationEventIdsKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubHomeMatchIdsKey]);
  const clubOfficialsByEventId =
    clubOfficials?.forKey === clubHomeMatchIdsKey ? clubOfficials.byEventId : null;

  // Le calendrier s'ouvre sur la grille : on veut d'abord voir le mois.
  // La liste chronologique reste à un clic pour répondre à "c'est quoi la
  // suite ?".
  const [view, setView] = useState<
    "list" | "month" | "results" | "officialMatches" | "clubEvents"
  >(forcedView ?? "month");
  const [createOpen, setCreateOpen] = useState(false);

  // Même ordre que "Mes Équipes" : l'équipe mère avant ses déclinaisons.
  const sortedResultsTeams = useMemo(
    () => (resultsTeams ? sortTeamsByGroup(resultsTeams) : []),
    [resultsTeams]
  );
  const [activeResultsTeamId, setActiveResultsTeamId] = useState<string | undefined>(
    sortedResultsTeams[0]?.id
  );
  // Ne fait pas juste confiance à l'état : si resultsTeams change de forme
  // après le montage (enfant sélectionné différent côté Famille, effectif
  // d'un coach modifié en direct via useRealtimeRefresh) et que l'équipe
  // choisie n'existe plus dans la nouvelle liste, l'id retenu deviendrait
  // orphelin et seasonListEvents ne matcherait plus rien — un fil Résultats
  // vide sans raison apparente. On retombe alors sur la première équipe
  // disponible plutôt que de garder un id qui ne correspond plus à rien.
  const activeResultsTeamIdResolved = sortedResultsTeams.some(
    (t) => t.id === activeResultsTeamId
  )
    ? activeResultsTeamId
    : sortedResultsTeams[0]?.id;

  // Mode "dropdown" (resultsTeamSelector) : plusieurs équipes cochées à la
  // fois plutôt qu'une seule active, même principe que TeamFilterDropdown
  // dans team-manager.tsx (Bureau, onglet Équipes) — retour de Cindy du
  // 2026-08-22, "comme dans l'onglet équipe du bureau". Tout coché par
  // défaut. Même astuce que team-manager.tsx pour les équipes qui
  // apparaissent après le montage (temps réel) : ajoutées automatiquement
  // à la sélection plutôt que masquées par défaut.
  const [selectedResultTeamIds, setSelectedResultTeamIds] = useState<Set<string>>(
    () => new Set(sortedResultsTeams.map((t) => t.id))
  );
  const knownResultTeamIdsRef = useRef(new Set(sortedResultsTeams.map((t) => t.id)));
  useEffect(() => {
    const newIds = sortedResultsTeams
      .map((t) => t.id)
      .filter((id) => !knownResultTeamIdsRef.current.has(id));
    if (newIds.length > 0) {
      setSelectedResultTeamIds((prev) => {
        const next = new Set(prev);
        newIds.forEach((id) => next.add(id));
        return next;
      });
    }
    knownResultTeamIdsRef.current = new Set(sortedResultsTeams.map((t) => t.id));
  }, [sortedResultsTeams]);

  // Extrait de seasonListEvents (retour de Cindy du 09/09 : "le calendrier
  // devient illisible... sans filtre par équipe visible" -- la grille du
  // mois/la vue Liste n'avaient jusqu'ici jamais accès à ce filtre,
  // pourtant déjà là pour les vues Résultats/Matchs/Événements). Fonction
  // partagée plutôt que deux copies : le bug du 2026-08-25 (un événement
  // "Équipes spécifiques" invisible du filtre parce que seul event.teamId
  // était regardé, jamais targetTeamIds) ne doit pouvoir se corriger qu'à
  // UN seul endroit, pas être réparé ici et oublié là.
  // Retour de Cindy du 11/09 : l'onglet actif ("pills") peut représenter
  // plusieurs vraies équipes à la fois (memberTeamIds, voir resultsTeams
  // ci-dessus) -- un événement matche dès qu'il touche N'IMPORTE
  // LAQUELLE d'entre elles, pas seulement l'id de l'onglet lui-même.
  // Repli sur [activeResultsTeamIdResolved] pour un onglet qui ne
  // représente que lui-même (cas de tous les jours, memberTeamIds
  // absent).
  const activeMemberTeamIds =
    sortedResultsTeams.find((t) => t.id === activeResultsTeamIdResolved)?.memberTeamIds ??
    (activeResultsTeamIdResolved != null ? [activeResultsTeamIdResolved] : []);

  // Carte "Classement" (retour de Cindy du 21/09) : chargée à part, côté
  // client, plutôt que dans le gros payload serveur de page.tsx -- ne
  // sert qu'à cet endroit précis (vues Résultats/Matchs officiels), pas à
  // chaque chargement du tableau de bord. Un fetch direct vers la FFBB
  // depuis le navigateur se heurterait à sa politique CORS (déjà vu sur
  // notifications_for_me) : /api/ffbb-ranking relaie donc la demande côté
  // serveur.
  //
  // Retour de Cindy du 21/09 ("U13M, Séniors M, U18M n'auront jamais de
  // match officiel ni de lien FFBB -- seules leurs déclinaisons en ont un,
  // U13M-1/U13M-2, Séniors 1/Séniors 2...") : l'onglet actif peut fusionner
  // une équipe mère SANS lien FFBB avec une ou plusieurs déclinaisons qui
  // EN ONT un, chacune dans sa PROPRE poule (voir activeMemberTeamIds
  // ci-dessus) -- un classement par équipe fusionnée ne suffit donc pas.
  // On interroge chaque vraie équipe représentée par l'onglet (1 à 2-3
  // selon les cas, jamais plus -- pas une vraie "boucle" au sens de la
  // règle de performance du CLAUDE.md, borné par le nombre d'équipes que
  // CE coach gère) et on ne garde que celles qui répondent avec un vrai
  // classement -- la mère sans lien FFBB configuré ressort vide en
  // silence (déjà géré par /api/ffbb-ranking), donc n'affiche simplement
  // rien plutôt qu'une carte "pas encore publié" en trop.
  const [ffbbRanking, setFfbbRanking] = useState<{
    status: "idle" | "loading" | "loaded" | "error";
    forKey: string | null;
    results: {
      teamId: string;
      entries: FfbbRankingEntry[];
      entriesPhase2: FfbbRankingEntry[];
      hasPhase2: boolean;
    }[];
  }>({ status: "idle", forKey: null, results: [] });
  // Retour de Cindy du 28/10 ("onglet Phase 1 / Phase 2") : null tant que
  // personne n'a cliqué -- l'onglet affiché par défaut est alors la phase
  // la plus récente qui a vraiment des données (2 si elle existe, sinon
  // 1), recalculé à chaque arrivée de nouvelles données. Un clic explicite
  // fige le choix, même si entre-temps la phase 2 apparaît.
  const [rankingPhase, setRankingPhase] = useState<1 | 2 | null>(null);
  // Même principe que rankingPhase ci-dessus, pour les listes de matchs
  // (Matchs officiels/Résultats) cette fois -- séparé de rankingPhase :
  // rien n'oblige à regarder la même phase sur les deux cartes en même
  // temps (ex. vérifier un résultat de phase 1 tout en consultant le
  // classement de phase 2).
  const [resultsPhase, setResultsPhase] = useState<1 | 2 | null>(null);

  const showRankingCard =
    resultsTeamSelector !== "dropdown" &&
    (view === "results" || view === "officialMatches") &&
    sortedResultsTeams.length > 0 &&
    Boolean(activeResultsTeamIdResolved);

  const activeMemberTeamIdsKey = activeMemberTeamIds.join(",");
  useEffect(() => {
    if (!showRankingCard || activeMemberTeamIdsKey === "") return;
    const teamIds = activeMemberTeamIdsKey.split(",");
    let cancelled = false;
    // Nettoyage du 19/10 (lint react-hooks/set-state-in-effect) : poser
    // explicitement status="loading" ici était redondant -- le rendu plus
    // bas (`isCurrent = ffbbRanking.forKey === activeMemberTeamIdsKey`)
    // détecte déjà "ancienne clé, à ignorer" tout seul dès que
    // activeMemberTeamIdsKey change, sans attendre ce setState. Supprimé
    // sans remplacement : comportement visuel strictement identique.
    // Retour de Cindy du 01/10 ("le chargement du classement est
    // extrêmement long à apparaître") : sans limite de temps, une panne
    // Supabase (vue en direct ce jour-là : jusqu'à 80s avant qu'une requête
    // échoue) laissait cette carte bloquée sur "chargement…" indéfiniment --
    // même filet de sécurité que l'ancien bouton "Synchroniser" (ffbb-
    // sync.tsx, 35s), ici 15s puisqu'il s'agit d'un simple affichage
    // automatique, pas d'une action volontaire à laisser plus de marge.
    const controllers = teamIds.map(() => new AbortController());
    const timeouts = controllers.map((c) => setTimeout(() => c.abort(), 15_000));
    Promise.all(
      teamIds.map((teamId, i) =>
        fetch(`/api/ffbb-ranking?teamId=${teamId}`, { signal: controllers[i].signal })
          .then((res) => res.json())
          .then(
            (data: { ranking?: FfbbRankingEntry[]; ranking2?: FfbbRankingEntry[]; hasPhase2?: boolean }) => ({
              teamId,
              entries: data.ranking ?? [],
              entriesPhase2: data.ranking2 ?? [],
              hasPhase2: data.hasPhase2 ?? false,
            })
          )
          .catch(() => ({
            teamId,
            entries: [] as FfbbRankingEntry[],
            entriesPhase2: [] as FfbbRankingEntry[],
            hasPhase2: false,
          }))
      )
    ).then((results) => {
      if (cancelled) return;
      setFfbbRanking({
        status: "loaded",
        forKey: activeMemberTeamIdsKey,
        // hasPhase2 garde une équipe qui vient tout juste de recevoir son
        // lien Phase 2 (ffbb-sync.tsx) mais n'a encore aucune ligne de
        // classement dans AUCUNE des deux phases (pas encore synchronisée,
        // ou FFBB qui n'a publié ni l'une ni l'autre) -- sans ça, l'onglet
        // Phase 1/Phase 2 resterait invisible jusqu'à la première synchro.
        results: results.filter((r) => r.entries.length > 0 || r.entriesPhase2.length > 0 || r.hasPhase2),
      });
    });
    return () => {
      cancelled = true;
      timeouts.forEach(clearTimeout);
      controllers.forEach((c) => c.abort());
    };
  }, [activeMemberTeamIdsKey, showRankingCard]);

  function matchesTeamFilter(e: AdminUpcomingEvent) {
    if (!resultsTeams || resultsTeams.length <= 1) return true;
    return resultsTeamSelector === "dropdown"
      ? e.teamId
        ? selectedResultTeamIds.has(e.teamId)
        : e.targetTeamIds && e.targetTeamIds.length > 0
          ? e.targetTeamIds.some((id) => selectedResultTeamIds.has(id))
          : true
      : e.teamId
        ? activeMemberTeamIds.includes(e.teamId)
        : !e.targetTeamIds ||
          e.targetTeamIds.length === 0 ||
          e.targetTeamIds.some((id) => activeMemberTeamIds.includes(id));
  }

  const canManage = Boolean(createTeams && createTeams.length > 0);

  // canManage dit "cet utilisateur gère AU MOINS une équipe" — un coach qui
  // coache l'U13F et joue en Séniors 1 voit les deux dans la même liste,
  // mais la policy RLS "coach update own team events" ne matche que
  // l'équipe réellement coachée. Sans ce calcul par carte, les crayons
  // Modifier/Supprimer/Ajouter le score apparaissaient aussi sur les
  // matchs Séniors — un clic dessus échouait sans le moindre message (une
  // policy RLS en UPDATE filtre la ligne au lieu de rejeter). Partagé
  // entre renderEventCard et renderResultCard (nettoyage du 31/08, même
  // formule dupliquée aux deux endroits).
  function canManageThisEvent(event: { teamId: string | null }) {
    return canManage && (event.teamId ? Boolean(createTeams?.some((t) => t.id === event.teamId)) : allowClubWide);
  }

  // Différenciation visuelle par nature d'événement (direction artistique
  // validée le 2026-08-23), partagée entre renderEventCard et
  // renderResultCard (nettoyage du 31/08 — même formule dupliquée aux deux
  // endroits, avec un léger écart préservé ici via `variant` plutôt que de
  // trancher lequel des deux avait raison) : "upcoming" ne porte "relative"
  // que pour un tournoi (badge interne positionné dessus) ; "result" porte
  // en plus "overflow-hidden" sur toutes les cartes depuis les confettis du
  // 26/08 (retour de Cindy) — ConfettiBurst se pose en position:fixed
  // plein écran depuis le 28/08 donc ces classes n'ont plus d'effet sur
  // LUI, mais gardées pour ne rien changer au reste du contenu de la carte.
  function eventCardShellClass(
    event: { event_type: string | null; cancelledAt?: string | null },
    style: { border: string },
    variant: "upcoming" | "result"
  ) {
    const isTournament = event.event_type === "TOURNAMENT";
    const prefix =
      variant === "result" ? "relative overflow-hidden " : isTournament ? "relative " : "";
    // Retour de Cindy du 30/10 ("plus visible au niveau des cartes, en
    // rouge") : prend le pas sur tournoi/match/entraînement -- "ça
    // n'a plus lieu" est l'info la plus importante de la carte, avant
    // même son type.
    if (event.cancelledAt) {
      return `${prefix}rounded-2xl border border-status-urgent/30 bg-status-urgent/5 p-4 shadow-sm border-l-4 border-l-status-urgent`;
    }
    if (isTournament) {
      return `${prefix}rounded-2xl border-2 border-dashed border-ubac-yellow bg-white p-4 shadow-sm`;
    }
    if (event.event_type === "REUNION") {
      // Bordure épaisse (retour de Cindy du 16/09, "ressortir des autres
      // événements") : signale "important", pas un simple entraînement --
      // combinée au badge plein (voir style.badge/typeStyles.REUNION dans
      // event-style.ts) plutôt qu'à la pastille pastel partagée par les
      // autres types. Retour de Cindy du 09/11 ("le trait des matchs
      // officiels est trop épais") : un match officiel partageait jusqu'ici
      // cette même épaisseur -- désormais séparé ci-dessous, lui ramené à
      // border-l-4 comme le reste. REUNION, pas visée par cette demande,
      // garde border-l-8.
      return `${prefix}rounded-2xl border border-navy/15 bg-white p-4 shadow-sm border-l-8 ${style.border}`;
    }
    if (event.event_type === "MATCH") {
      return `${prefix}rounded-2xl border border-navy/15 bg-white p-4 shadow-sm border-l-4 ${style.border}`;
    }
    return `${prefix}rounded-2xl border border-zinc-100 bg-white p-4 shadow-sm border-l-4 ${style.border}`;
  }

  // Retour de Cindy du 2026-08-25 ("je ne peux pas modifier ce que je veux,
  // il faudrait qu'il se réouvre comme lors d'une création, meme visuel,
  // pas un popup") : le formulaire de modification n'est plus une modale à
  // part (state edit* + confirmEdit, retiré) mais CreateEventForm lui-même
  // en mode édition (prop editingEvent) — mêmes champs, y compris
  // "Événement payant", jamais en reste par rapport à la création.
  const [editingEvent, setEditingEvent] = useState<AdminUpcomingEvent | null>(null);
  const [deleteEventTarget, setDeleteEventTarget] = useState<AdminUpcomingEvent | null>(null);
  // Retour de Cindy du 29/08 ("Test vue bénévoles" resté sans qu'on
  // comprenne comment supprimer l'événement) : supprimer un événement ne
  // supprime jamais sa collecte de suivi (event_id passé à null plutôt que
  // supprimée en cascade, exprès — voir 20260825000000_paid_events.sql,
  // pour ne jamais perdre un historique de paiements réels). Sans
  // avertissement, une collecte de test/événement payant supprimé restait
  // orpheline sans que rien ne le signale ici. Décoché par défaut : garde
  // le même filet de sécurité qu'avant pour un vrai stage déjà payé par des
  // familles — supprimer les paiements reste un choix explicite, jamais
  // la conséquence machinale d'un clic sur "Supprimer l'événement".
  const [deleteCollecteToo, setDeleteCollecteToo] = useState(false);
  // Retour de Cindy du 12/09 ("Répéter") : "cette occurrence uniquement"
  // par défaut -- ne s'affiche/ne compte que pour un événement issu d'une
  // série (deleteEventTarget.seriesId non nul), voir le ConfirmDialog plus
  // bas.
  const [deleteSeriesScope, setDeleteSeriesScope] = useState<"one" | "following">("one");

  // Retour de Cindy du 30/10 ("un créneau annulé, comité des fêtes") :
  // distinct de deleteEventTarget -- annuler laisse l'événement en place
  // (juste marqué), jamais une suppression. Motif obligatoire : cancelError
  // affiche "motif obligatoire" sans fermer le dialogue tant que
  // cancelReasonInput est vide (même geste que les erreurs d'écriture
  // existantes, voir confirmCancelEvent plus bas). Une seule occurrence à
  // la fois, volontairement -- pas de choix de portée série comme pour
  // Supprimer/Modifier (besoin ponctuel, pas récurrent).
  const [cancelEventTarget, setCancelEventTarget] = useState<AdminUpcomingEvent | null>(null);
  const [cancelReasonInput, setCancelReasonInput] = useState("");
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Retour de Cindy du 12/09 ("Répéter") : même choix qu'à la suppression,
  // mais pour "Modifier" -- editSeriesChoiceTarget porte l'événement en
  // attente de ce choix (avant d'ouvrir CreateEventForm), editScope le choix
  // retenu (lu une fois dans onUpdated ci-dessous pour décider de propager
  // ou non). Jamais affiché pour un événement isolé (seriesId nul) : le clic
  // sur "Modifier" ouvre alors directement le formulaire, comme avant.
  const [editSeriesChoiceTarget, setEditSeriesChoiceTarget] = useState<AdminUpcomingEvent | null>(null);
  const [editScope, setEditScope] = useState<"one" | "following">("one");

  function startEditingEvent(event: AdminUpcomingEvent) {
    if (event.seriesId) {
      setEditScope("one");
      setEditSeriesChoiceTarget(event);
    } else {
      setEditingEvent(event);
    }
  }

  // Déclenché par le bouton "Supprimer" ; la confirmation elle-même vit
  // dans deleteEventTarget + le <ConfirmDialog> rendu plus bas (retour de
  // Cindy du 2026-08-21 : la popup native window.confirm() ne ressemble
  // pas à l'appli et affiche son propre chrome de navigateur, impossible
  // à styler ou à retirer).
  async function confirmDeleteEvent(
    event: AdminUpcomingEvent,
    alsoDeleteCollecte: boolean,
    seriesScope: "one" | "following" = "one"
  ) {
    setDeleteEventTarget(null);
    // Retour de Cindy du 12/09 ("cette occurrence uniquement" / "cette
    // occurrence et les suivantes") : n'a d'effet que si l'événement fait
    // partie d'une série (seriesId non nul) -- sinon deleteFollowing reste
    // toujours false, comportement identique à avant ce correctif.
    const deleteFollowing = seriesScope === "following" && Boolean(event.seriesId);
    // Disparition immédiate plutôt que d'attendre le rafraîchissement
    // temps réel — retour de Cindy du 2026-08-21, même correctif que la
    // création/modification ci-dessus. Levée avant sendEventPush (network,
    // potentiellement lent) et pas seulement avant le delete : sinon le
    // clic restait bloqué en apparence jusqu'à ce que CET appel-là
    // termine, reproduisant exactement le même délai perçu sous un autre
    // nom.
    setLocalEvents((prev) =>
      prev.filter((e) =>
        deleteFollowing
          ? !(e.seriesId === event.seriesId && e.start_time >= event.start_time)
          : e.id !== event.id
      )
    );

    // Bonus, pas bloquant pour l'utilisateur (déjà reparti visuellement
    // ci-dessus) mais toujours attendu ici : voir event-push.ts. Envoyé
    // avant la suppression — push_targets_for_event a besoin de retrouver
    // l'événement pour savoir à qui l'envoyer, ce qui ne serait plus
    // possible une fois la ligne effacée. Une seule notification même pour
    // "et les suivantes" : elle mentionne cette occurrence précise, pas
    // question d'en envoyer une par occurrence supprimée.
    const when = new Date(event.start_time).toLocaleDateString("fr-FR", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    const heure = new Date(event.start_time).toLocaleTimeString("fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const lieu = event.salle || event.location;
    // Attendu, cette fois : la ligne doit encore exister côté serveur au
    // moment où push_targets_for_event la cherche.
    await sendEventPush(
      event.id,
      `UBAC — ${event.teamName}`,
      deleteFollowing
        ? `Annulé : ${when} à ${heure}${lieu ? ` · ${lieu}` : ""} et les suivant(e)s.`
        : `Annulé : ${when} à ${heure}${lieu ? ` · ${lieu}` : ""}.`
    );

    const supabase = createClient();
    // Vérifiés (audit du 31/08) : RLS peut bloquer une suppression sans
    // lever d'erreur (0 ligne affectée) — l'événement resterait alors en
    // base, prêt à réapparaître au prochain rafraîchissement temps réel,
    // alors que la notification d'annulation ci-dessus est déjà partie.
    const { error: deleteEventError } = deleteFollowing
      ? await supabase
          .from("events")
          .delete()
          .eq("series_id", event.seriesId!)
          .gte("start_time", event.start_time)
      : await supabase.from("events").delete().eq("id", event.id);
    if (deleteEventError) {
      console.error("[calendar-view] suppression de l'événement échouée:", deleteEventError);
    }
    if (alsoDeleteCollecte && event.collecteId) {
      // cotisations.collecte_id est en "on delete cascade" (migration
      // 20260802000000) : ses participants et paiements enregistrés
      // disparaissent avec elle, pas besoin d'un second appel.
      const { error: deleteCollecteError } = await supabase
        .from("collectes")
        .delete()
        .eq("id", event.collecteId);
      if (deleteCollecteError) {
        console.error("[calendar-view] suppression de la collecte échouée:", deleteCollecteError);
      }
    }
  }

  // Retour de Cindy du 30/10 ("un créneau annulé, comité des fêtes") :
  // même squelette que confirmDeleteEvent ci-dessus (optimiste avant
  // l'écriture, push AVANT l'update pour que push_targets_for_event
  // retrouve encore l'événement) mais un UPDATE, jamais un DELETE --
  // l'événement reste en place, juste marqué. Motif obligatoire : refuse
  // de continuer (et affiche l'erreur dans le ConfirmDialog, sans le
  // fermer) tant que cancelReasonInput est vide.
  async function confirmCancelEvent(event: AdminUpcomingEvent) {
    const reason = cancelReasonInput.trim();
    if (!reason) {
      setCancelError("Le motif est obligatoire.");
      return;
    }
    setCancelEventTarget(null);
    setCancelError(null);
    const cancelledAt = new Date().toISOString();
    // Retour de Cindy du 30/10 ("tous les joueurs concernés passent en
    // absents") : présents + absents + en attente réunis -- tout le monde
    // qui pouvait répondre à CET événement, peu importe sa réponse
    // précédente (un "présent" sur un événement qui n'a plus lieu n'a plus
    // de sens). Dédoublonné par id : un joueur d'une équipe sœur/multi-
    // cible pourrait en théorie apparaître dans deux de ces listes.
    const concernedPlayers = Array.from(
      new Map(
        [...(event.presentPlayers ?? []), ...(event.absentPlayers ?? []), ...(event.pendingPlayers ?? [])].map(
          (p) => [p.id, p]
        )
      ).values()
    );
    setLocalEvents((prev) =>
      prev.map((e) =>
        e.id === event.id
          ? {
              ...e,
              cancelledAt,
              cancelledReason: reason,
              presentPlayers: [],
              pendingPlayers: [],
              absentPlayers: concernedPlayers,
              // Oublié au premier passage (constaté en direct, 30/10) :
              // "X présents/Y absents/Z en attente" tout en haut de la
              // carte vient de CE compteur séparé, pas des listes
              // nominatives ci-dessus (lui reste sur l'effectif complet de
              // l'événement, voir son commentaire sur AdminUpcomingEvent) --
              // sans lui, le résumé affichait encore l'ancien total pendant
              // que la liste "Absent(e)s" dépliée, elle, était déjà à jour.
              rsvpCounts: {
                present: 0,
                absent: e.rsvpCounts.present + e.rsvpCounts.absent + e.rsvpCounts.pending,
                late: e.rsvpCounts.late,
                pending: 0,
              },
            }
          : e
      )
    );

    const when = new Date(event.start_time).toLocaleDateString("fr-FR", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    const heure = new Date(event.start_time).toLocaleTimeString("fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const lieu = event.salle || event.location;
    await sendEventPush(
      event.id,
      `UBAC — ${event.teamName}`,
      `Annulé : ${when} à ${heure}${lieu ? ` · ${lieu}` : ""} — Motif : ${reason}.`
    );

    const supabase = createClient();
    const { error: cancelEventError } = await supabase
      .from("events")
      .update({ cancelled_at: cancelledAt, cancelled_reason: reason })
      .eq("id", event.id);
    if (cancelEventError) {
      console.error("[calendar-view] annulation de l'événement échouée:", cancelEventError);
    }
    // Un seul envoi groupé pour tout le monde (jamais une boucle, voir
    // CLAUDE.md §6) -- même mécanisme d'upsert que rsvp-buttons.tsx.
    if (concernedPlayers.length > 0) {
      const { error: rsvpError } = await supabase.from("rsvps").upsert(
        concernedPlayers.map((p) => ({ event_id: event.id, player_id: p.id, status: "ABSENT" })),
        { onConflict: "event_id,player_id" }
      );
      if (rsvpError) {
        console.error("[calendar-view] passage en absent des joueurs concernés échoué:", rsvpError);
      }
    }
    setCancelReasonInput("");
  }

  // Symétrique de confirmCancelEvent ci-dessus : pas de confirmation
  // nécessaire (action réversible et peu risquée, à la différence d'une
  // suppression) -- un clic suffit à rouvrir l'événement.
  async function reactivateEvent(event: AdminUpcomingEvent) {
    setLocalEvents((prev) =>
      prev.map((e) => (e.id === event.id ? { ...e, cancelledAt: null, cancelledReason: null } : e))
    );

    const when = new Date(event.start_time).toLocaleDateString("fr-FR", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    const heure = new Date(event.start_time).toLocaleTimeString("fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const lieu = event.salle || event.location;
    await sendEventPush(
      event.id,
      `UBAC — ${event.teamName}`,
      `Réactivé : ${when} à ${heure}${lieu ? ` · ${lieu}` : ""} a finalement bien lieu.`
    );

    const supabase = createClient();
    const { error: reactivateError } = await supabase
      .from("events")
      .update({ cancelled_at: null, cancelled_reason: null })
      .eq("id", event.id);
    if (reactivateError) {
      console.error("[calendar-view] réactivation de l'événement échouée:", reactivateError);
    }
  }

  // Retour de Cindy du 12/09 ("Répéter", "cette occurrence et les
  // suivantes") : appliqué APRÈS que l'occurrence éditée elle-même a été
  // enregistrée par CreateEventForm (onUpdated) -- ne touche jamais
  // start_time/end_time/impact_time, propres à chaque date, seulement les
  // champs qui décrivent l'événement lui-même. `gt` (strictement après),
  // pas `gte` : l'occurrence éditée a déjà reçu son propre update, un
  // `gte` la réécrirait une seconde fois pour rien.
  async function propagateToFollowingOccurrences(updated: AdminUpcomingEvent) {
    const supabase = createClient();
    const { error } = await supabase
      .from("events")
      .update({
        title: updated.title,
        event_type: updated.event_type,
        is_home: updated.isHome,
        location: updated.location,
        salle: updated.salle,
        notes: updated.notes,
        team_id: updated.teamId,
        target_team_ids: updated.targetTeamIds,
      })
      .eq("series_id", updated.seriesId!)
      .gt("start_time", updated.start_time);
    if (error) {
      console.error("[calendar-view] propagation aux occurrences suivantes échouée:", error);
      return;
    }
    const teamName = createTeams?.find((t) => t.id === updated.teamId)?.name ?? updated.teamName;
    setLocalEvents((prev) =>
      prev.map((e) =>
        e.seriesId === updated.seriesId && e.start_time > updated.start_time
          ? {
              ...e,
              title: updated.title,
              event_type: updated.event_type,
              isHome: updated.isHome,
              location: updated.location,
              salle: updated.salle,
              notes: updated.notes,
              teamId: updated.teamId,
              targetTeamIds: updated.targetTeamIds,
              teamName,
            }
          : e
      )
    );
  }

  // Source unique des filtres "Masquer les entraînements" ET équipe
  // (retour de Cindy du 09/09, ajouté ici pour que la grille du mois/le
  // panneau du jour/la liste Événements en bénéficient aussi) : localEvents
  // reste intact (édition/suppression en ont besoin en entier), seule
  // cette liste dérivée alimente l'affichage. matchesTeamFilter est un
  // no-op (retourne toujours true) tant que `resultsTeams` n'est pas
  // fourni ou n'a qu'une seule équipe -- inchangé pour tous les appels
  // existants qui ne le passent pas encore. matchesTeamFilter n'est pas
  // dans les deps : c'est une fonction déclarée dans le corps du
  // composant (pas un Hook), ses propres dépendances (resultsTeams,
  // resultsTeamSelector, selectedResultTeamIds, activeResultsTeamIdResolved)
  // sont listées explicitement ci-dessous à sa place.
  const visibleEvents = useMemo(() => {
    // Retour de Cindy du 27/10 ("je n'ai plus les matchs à venir") : bug
    // trouvé en direct -- "Filtrer par type" (hiddenEventTypes) est un
    // réglage GÉNÉRAL du compte (profiles.calendar_hidden_event_types,
    // pensé pour désencombrer le Calendrier des entraînements) mais
    // s'appliquait aussi à l'onglet dédié "Matchs officiels" -- si "Match
    // officiel" est décoché là-bas un jour (Calendrier), cet onglet, dont
    // MATCH est tout le contenu, se retrouve vide sans la moindre
    // explication. matchesSeasonView restreint déjà strictement cette vue
    // à event_type === "MATCH" ; lui appliquer EN PLUS le réglage général
    // n'a jamais de sens ici, contrairement au Calendrier/Événements où il
    // sert justement à masquer les entraînements trop nombreux.
    const skipHiddenTypesFilter = view === "officialMatches";
    const afterTypeFilter = skipHiddenTypesFilter
      ? localEvents
      : localEvents.filter((e) => !isHiddenByTypeFilter(e, hiddenEventTypes));
    const base = afterTypeFilter.filter(matchesTeamFilter);
    // Retour de Cindy du 12/09 ("Matchs officiels du club") : ajoutés APRÈS
    // matchesTeamFilter, jamais soumis à ce filtre-là -- celui-ci ne parle
    // que "parmi MES équipes, lesquelles afficher", alors que ces matchs-là
    // sont volontairement ceux des AUTRES équipes. hiddenEventTypes
    // s'applique quand même (sauf sur "Matchs officiels"/"Résultats", voir
    // skipHiddenTypesFilter ci-dessus) : masquer "Match officiel" via
    // "Filtrer par type" les cache aussi ici, pour ne jamais les faire
    // réapparaître par une voie détournée. Dédoublonnés par id contre
    // localEvents (pas seulement `base`) : un match qui concerne déjà ce
    // viewer ne doit jamais s'afficher deux fois, même s'il a été filtré
    // de `base` par ailleurs (équipe/type masqués).
    if (!showClubMatches || !clubMatches) return base;
    // Retour de Cindy du 02/12 (Patrice, coach U18 ET U11X : "quand il
    // clique sur Tout le club il ne voit pas ceux qui l'intéressent") : les
    // matchs de SES AUTRES équipes (pastille non sélectionnée) étaient
    // retirés des deux côtés -- de `base` par la pastille, et de la liste du
    // club par le dédoublonnage contre localEvents. "Tout le club" doit au
    // contraire montrer tous les matchs : ceux de ses autres équipes
    // reviennent ici avec leur vraie carte (réponse de présence,
    // Organisation...), pas la version "consultation seule" du club.
    // Le filtre par type (hiddenEventTypes) reste respecté (afterTypeFilter).
    const baseIds = new Set(base.map((e) => e.id));
    const ownOtherTeamMatches = afterTypeFilter.filter(
      (e) => !baseIds.has(e.id) && e.event_type === "MATCH"
    );
    const ownIds = new Set(localEvents.map((e) => e.id));
    const extra = clubMatches.filter(
      (e) => !ownIds.has(e.id) && (skipHiddenTypesFilter || !isHiddenByTypeFilter(e, hiddenEventTypes))
    );
    return [...base, ...ownOtherTeamMatches, ...extra].sort(byStartTime);
    // matchesTeamFilter et byStartTime sont des fonctions déclarées dans le
    // corps du composant (pas des Hooks) ; leurs propres dépendances sont
    // déjà listées ci-dessous, à leur place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    localEvents,
    hiddenEventTypes,
    resultsTeams,
    resultsTeamSelector,
    selectedResultTeamIds,
    activeResultsTeamIdResolved,
    showClubMatches,
    clubMatches,
    view,
  ]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, AdminUpcomingEvent[]>();
    visibleEvents.forEach((e) => {
      const key = toKey(new Date(e.start_time));
      const list = map.get(key) ?? [];
      list.push(e);
      map.set(key, list);
    });
    return map;
  }, [visibleEvents]);

  const birthdaysByMonthDay = useMemo(
    () => groupBirthdaysByMonthDay(birthdayMembers),
    [birthdayMembers]
  );

  // Anniversaires à moins de 7 jours : ex-encart "Anniversaires de la
  // semaine" (supprimé), désormais réinjectés à leur date exacte dans le
  // fil chronologique de la vue Liste — même donnée, même fenêtre de 7
  // jours, juste plus d'encart séparé qui doublonnait l'info.
  const nearBirthdays = useMemo(() => upcomingBirthdays(birthdayMembers), [birthdayMembers]);

  // Changer de mois (refait le 07/12, base arrêtée deux fois pendant un
  // défilement des mois : chaque flèche rechargeait toute la page, jusqu'à 10
  // fois en 3 secondes pour une seule personne). Règle choisie par Cindy :
  // mois par mois, et on ne passe pas au suivant tant que tout n'est pas
  // chargé.
  // - mois déjà chargé (useTrainingsWindow) : affiché tout de suite, aucune
  //   requête, on note juste ?month=... dans l'adresse ;
  // - sinon : un rechargement, flèches et glissement du doigt bloqués jusqu'à
  //   l'arrivée des données (monthLoading), donc jamais deux à la fois.
  // Plus de préchargement au survol/toucher des flèches : c'était un
  // rechargement complet de plus à chaque appui.
  function monthParamFor(d: Date) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }

  const loadedWindow = useTrainingsWindow();
  const loadedStart = loadedWindow?.start ?? null;
  const loadedEnd = loadedWindow?.end ?? null;
  // Vrai de la demande jusqu'à l'arrivée RÉELLE de la nouvelle période. Pas
  // useTransition : il repasse à "terminé" avant que les données soient là
  // (vérifié), les flèches se débloqueraient trop tôt.
  const [monthLoad, setMonthLoad] = useState<"idle" | "loading" | "late">("idle");
  const monthLoading = monthLoad === "loading";
  const loadedKey = `${loadedStart}|${loadedEnd}`;
  const [prevLoadedKey, setPrevLoadedKey] = useState(loadedKey);
  if (loadedKey !== prevLoadedKey) {
    setPrevLoadedKey(loadedKey);
    setMonthLoad("idle");
  }
  // Filet de sécurité (réseau coupé, erreur serveur) : les flèches ne doivent
  // pas rester bloquées, mais un mois jamais arrivé ne doit pas non plus passer
  // pour un mois sans entraînement -- message et bouton "Réessayer" plus bas.
  useEffect(() => {
    if (!monthLoading) return;
    const timer = setTimeout(() => setMonthLoad("late"), MONTH_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [monthLoading]);

  function navigateToMonth(d: Date) {
    const params = new URLSearchParams(window.location.search);
    const alreadyInUrl = params.get("month") === monthParamFor(d);
    params.set("month", monthParamFor(d));
    const href = `/dashboard?${params.toString()}`;

    // La grille entière, cases grises des mois voisins comprises.
    const days = buildMonthGrid(d);
    const gridEnd = new Date(days[days.length - 1]);
    gridEnd.setHours(23, 59, 59, 0);
    const isLoaded =
      loadedStart !== null &&
      loadedEnd !== null &&
      days[0] >= new Date(loadedStart) &&
      gridEnd <= new Date(loadedEnd);
    setMonthLoad(isLoaded ? "idle" : "loading");
    if (isLoaded) {
      window.history.replaceState(null, "", href);
    } else if (alreadyInUrl) {
      // "Réessayer" : même adresse, il faut forcer la demande.
      router.refresh();
    } else {
      // scroll: false -- sinon la page remonte tout en haut à l'arrivée du
      // mois, alors qu'on regarde la grille (vérifié).
      router.replace(href, { scroll: false });
    }
  }

  function goToday() {
    const now = new Date();
    setViewMonth(now);
    setSelectedDate(now);
    navigateToMonth(now);
  }

  function step(amount: number) {
    setSlideDir(amount);
    // Même jour dans le mois voulu, ou son dernier jour s'il est plus court :
    // un simple setMonth() depuis un 31 sautait février (31 janvier -> 3 mars).
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth() + amount;
    const lastDay = new Date(year, month + 1, 0).getDate();
    const d = new Date(year, month, Math.min(viewMonth.getDate(), lastDay));
    setViewMonth(d);
    setSelectedDate(d);
    navigateToMonth(d);
  }

  const selectedKey = toKey(selectedDate);

  const headerLabel = viewMonth.toLocaleDateString("fr-FR", {
    month: "long",
    year: "numeric",
  });

  const gridDays = useMemo(() => buildMonthGrid(viewMonth), [viewMonth]);

  const detailEvents = eventsByDate.get(selectedKey) ?? [];
  const detailBirthdays = birthdaysByMonthDay.get(monthDayKey(selectedDate)) ?? [];

  // "Ce week-end au club" (retour de Cindy du 13/11), calculé dans
  // weekend-strip.tsx (même calcul que l'espace Enfant).
  // - Bureau : tous les matchs du week-end parmi les événements affichés.
  // - Coach / Famille : "Venez encourager !" -- les matchs officiels à
  //   domicile de TOUT le club ce week-end, même hors de leurs équipes, lus
  //   en une seule petite requête au chargement du calendrier (week-end
  //   seulement, matchs non annulés), complétés par leurs propres matchs.
  const toWeekendSource = (e: AdminUpcomingEvent): WeekendSourceEvent => ({
    id: e.id,
    eventType: e.event_type,
    startTime: e.start_time,
    endTime: e.end_time,
    title: e.title,
    teamName: e.teamName,
    isHome: e.isHome,
    salle: e.salle,
    location: e.location,
    awayVenueAddress: e.awayVenueAddress,
    cancelledAt: e.cancelledAt,
  });
  const [clubWeekendEvents, setClubWeekendEvents] = useState<WeekendSourceEvent[]>([]);
  useEffect(() => {
    if (isBureau || forcedView) return;
    let stale = false;
    const { start, end } = weekendWindow(new Date());
    createClient()
      .from("events")
      .select("id, title, event_type, start_time, end_time, is_home, salle, location, away_venue_address, cancelled_at, teams(name, is_demo)")
      .eq("event_type", "MATCH")
      .is("cancelled_at", null)
      .gte("start_time", start.toISOString())
      .lt("start_time", end.toISOString())
      .then(({ data }) => {
        if (stale || !data) return;
        setClubWeekendEvents(
          // Jamais un match d'équipe démo (retour de Cindy du 18/11) -- même
          // règle que "Tout le club" ci-dessus.
          data
            .filter((e) => {
              const t = e.teams as unknown as { is_demo: boolean | null } | { is_demo: boolean | null }[] | null;
              return !(Array.isArray(t) ? t[0]?.is_demo : t?.is_demo);
            })
            .map((e) => {
            const team = e.teams as unknown as { name: string | null } | { name: string | null }[] | null;
            return {
              id: e.id as string,
              eventType: e.event_type as string | null,
              startTime: e.start_time as string,
              endTime: (e.end_time as string | null) ?? null,
              title: (e.title as string | null) ?? null,
              teamName: (Array.isArray(team) ? team[0]?.name : team?.name) ?? null,
              isHome: (e.is_home as boolean | null) ?? null,
              salle: (e.salle as string | null) ?? null,
              location: (e.location as string | null) ?? null,
              awayVenueAddress: (e.away_venue_address as string | null) ?? null,
              cancelledAt: null,
            };
          })
        );
      });
    return () => {
      stale = true;
    };
  }, [isBureau, forcedView]);
  const weekendMatches = isBureau
    ? buildWeekendMatches(visibleEvents.map(toWeekendSource), today)
    : buildWeekendMatches(
        [
          ...clubWeekendEvents,
          ...visibleEvents.map(toWeekendSource).filter((e) => !clubWeekendEvents.some((c) => c.id === e.id)),
        ],
        today
      );

  // Un appui sur un match de la bande "Ce week-end" ouvre son jour dans la
  // grille du mois et fait défiler jusqu'au détail du jour.
  function selectDayKey(dayKey: string) {
    const [y, m, d] = dayKey.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    setSelectedDate(date);
    if (date.getMonth() !== viewMonth.getMonth() || date.getFullYear() !== viewMonth.getFullYear()) {
      setSlideDir(date > viewMonth ? 1 : -1);
      setViewMonth(date);
      navigateToMonth(date);
    }
    if (view !== "month") setView("month");
    requestAnimationFrame(() =>
      document.getElementById("calendar-day-detail")?.scrollIntoView({ behavior: "smooth", block: "start" })
    );
  }

  // Changer de mois en glissant le doigt sur la grille (retour de Cindy du
  // 13/11). Garde-fous : un geste qui part tout près d'un bord de l'écran
  // est ignoré (geste "retour" de l'iPhone / d'Android), et seul un geste
  // franchement horizontal et assez long compte -- faire défiler la page
  // vers le bas ne change jamais de mois. Les flèches restent.
  function onGridTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    if (!t || t.clientX < 24 || t.clientX > window.innerWidth - 24) {
      touchStartRef.current = null;
      return;
    }
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  }
  function onGridTouchEnd(e: React.TouchEvent) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t || monthLoading) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (e.cancelable) e.preventDefault();
    step(dx < 0 ? 1 : -1);
  }

  // Points vert / rouge des résultats dans la grille : jamais pour le Bureau
  // sur "toutes les équipes" (illisible avec 17 équipes), seulement dès
  // qu'il restreint le filtre ; toujours pour Coach / Famille.
  const showResultDots = !isBureau || selectedResultTeamIds.size < sortedResultsTeams.length;

  // Vue Liste : tout ce qui reste à venir, du plus proche au plus lointain.
  // Le seuil est le début de la journée pour qu'un match du matin ne
  // disparaisse pas de la liste l'après-midi même.
  const upcomingEvents = useMemo(() => {
    const from = startOfTodayMs();
    return visibleEvents
      .filter((e) => new Date(e.start_time).getTime() >= from)
      .sort(byStartTime);
  }, [visibleEvents]);

  // Retour de Cindy du 12/09 ("ouvrir les besoins d'organisation en
  // automatique dès le prochain événement") : upcomingEvents ci-dessus est
  // déjà trié du plus proche au plus lointain -- le premier élément EST le
  // prochain événement, peu importe son type (voir renderEventCard, seul
  // à comparer son event.id à celui-ci pour ouvrir sa boîte Organisation
  // par défaut). Recalculé à chaque changement de upcomingEvents (filtre
  // équipe compris) : si le prochain événement sort du filtre actif, plus
  // aucune carte visible n'est ouverte d'office, jamais une carte au
  // hasard.
  const nextEventId = upcomingEvents[0]?.id ?? null;

  // Les vues "saison" (Résultats / Matchs officiels / Événements)
  // partagent le même principe : tout le calendrier de la saison filtré
  // par type, joué ou non, dans l'ordre chronologique — même logique que
  // la page FFBB (J1, J2, J3...) plutôt qu'un historique séparé du
  // planning. Un événement à venir apparaît donc aussi (sans score pour
  // un match — renderResultCard gère l'affichage "à venir" et empêche
  // d'en saisir un avant que le match ait réellement eu lieu).
  function matchesSeasonView(eventType: string | null, kind: typeof view) {
    switch (kind) {
      case "results":
        return isMatchType(eventType); // MATCH + FRIENDLY (Famille/Enfant, inchangé).
      case "officialMatches":
        return eventType === "MATCH";
      case "clubEvents":
        // Tout le calendrier du club sauf les matchs officiels.
        return eventType !== "MATCH";
      default:
        return false;
    }
  }

  const seasonListEvents = useMemo(() => {
    return visibleEvents
      .filter((e) => {
        if (!matchesSeasonView(e.event_type, view)) return false;
        // Retour de Cindy du 29/08 : "Événements" (clubEvents) ne doit plus
        // montrer un entraînement/événement passé dès le lendemain — seuil
        // sur le début de journée (comme upcomingEvents plus haut) pour
        // qu'un événement du matin reste visible tout le jour même, et ne
        // disparaisse que le jour suivant. "Matchs officiels" garde sa
        // logique saison complète, inchangée.
        if (view === "clubEvents" && new Date(e.start_time).getTime() < startOfTodayMs()) {
          return false;
        }
        // Filtre équipe : plus besoin de le refaire ici, déjà appliqué en
        // amont par visibleEvents (voir matchesTeamFilter) -- chaque
        // événement qui arrive jusqu'ici le respecte déjà.
        return true;
      })
      .sort(byStartTime);
    // matchesSeasonView n'est pas dans les deps : fonction déclarée dans
    // le corps du composant (pas un Hook), sans état propre -- son seul
    // paramètre variable (`view`) est déjà listé ci-dessous.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleEvents, view]);

  // Retour de Cindy du 28/10 ("onglet Phase 2 dans Matchs officiels") :
  // seul "Matchs officiels" propose cet onglet (results/clubEvents --
  // Famille/Événements -- n'ont pas cette notion). Même logique de "phase
  // la plus récente par défaut" que rankingPhase/ffbbRanking plus haut,
  // mais à partir des matchs déjà en mémoire (visibleEvents, filtré par
  // équipe en amont via matchesTeamFilter, seul le type d'événement reste
  // à vérifier ici) : aucune requête de plus, juste une étiquette déjà
  // posée par la synchro FFBB.
  const isPhasedView = view === "officialMatches";
  const anyResultsPhase2 =
    isPhasedView &&
    visibleEvents.some(
      (e) => e.event_type === "MATCH" && normalizeFfbbPhase(e.ffbbPhase) === FFBB_PHASE_2
    );
  // anyResultsPhase2 décide en premier (pas juste resultsPhase ?? ...) :
  // sans ça, choisir "Phase 2" sur une équipe qui l'a puis basculer vers
  // une équipe qui ne l'a pas garderait le filtre sur 2 en silence --
  // l'onglet disparaît (anyResultsPhase2 redevient faux) mais le filtre
  // continuerait de ne garder que du vide, masquant la vraie phase 1.
  const displayResultsPhase = anyResultsPhase2 ? (resultsPhase ?? FFBB_PHASE_2) : FFBB_PHASE_1;
  const phasedSeasonListEvents = isPhasedView
    ? seasonListEvents.filter((e) => normalizeFfbbPhase(e.ffbbPhase) === displayResultsPhase)
    : seasonListEvents;

  // Anniversaires + événements mélangés dans un seul fil chronologique,
  // triés ensemble : un anniversaire vaut minuit ce jour-là (avant tout
  // événement du même jour, qui a lui une vraie heure), donc il ouvre
  // naturellement la journée plutôt que de s'intercaler au hasard.
  const upcomingListItems = useMemo(() => {
    type ListItem =
      | { kind: "event"; date: Date; event: AdminUpcomingEvent }
      | { kind: "birthday"; date: Date; member: BirthdaySource };
    const items: ListItem[] = upcomingEvents.map((event) => ({
      kind: "event",
      date: new Date(event.start_time),
      event,
    }));
    nearBirthdays.forEach((member) => {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() + member.daysUntil);
      items.push({ kind: "birthday", date, member });
    });
    return items.sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [upcomingEvents, nearBirthdays]);

  // Une seule carte pour les deux vues : la liste et le detail du jour
  // affichent exactement le meme evenement, avec les memes compteurs.
  // Match exempt (07/12) : carte à part (exempt-card.tsx), pour "à venir"
  // comme pour "résultats". Modifier/Supprimer restent possibles pour qui
  // gère l'équipe ; ni Annuler ni Réactiver, sans objet ici.
  function renderExemptCard(event: AdminUpcomingEvent) {
    return (
      <ExemptCard
        key={event.id}
        teamName={event.teamName}
        startTime={event.start_time}
        actions={
          canManageThisEvent(event) && (
            <div className="-mr-2 -mt-2 flex shrink-0 items-center">
              <button
                onClick={() => startEditingEvent(event)}
                title="Modifier"
                className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => {
                  setDeleteEventTarget(event);
                  setDeleteCollecteToo(false);
                  setDeleteSeriesScope("one");
                }}
                title="Supprimer"
                className="flex h-7 w-7 items-center justify-center rounded-full text-red-400 hover:bg-red-50 hover:text-red-600"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )
        }
      />
    );
  }

  function renderEventCard(event: AdminUpcomingEvent) {
    if (isExemptMatch(event.event_type, event.title)) return renderExemptCard(event);
    const style = styleFor(event.event_type);
    // "À faire" (retour de Cindy du 18/09, portée "Personnes spécifiques")
    // : un événement sans équipe, de type "Événement club" (OTHER, forcé
    // par create-event-form pour cette portée) mais avec des personnes
    // ciblées directement (targetProfileIds) -- jamais le cas d'un
    // événement "Tous les groupes" classique, qui n'a pas ce tableau
    // rempli. Badge bleu dédié plutôt que le parquet générique d'OTHER,
    // pour qu'il ressorte comme une consigne personnelle, pas un
    // événement club ordinaire.
    const isPersonalTaskEvent =
      event.event_type === "OTHER" &&
      !event.teamId &&
      (!event.targetTeamIds || event.targetTeamIds.length === 0) &&
      Boolean(event.targetProfileIds && event.targetProfileIds.length > 0);
    const effectiveStyle = isPersonalTaskEvent
      ? { ...style, badge: "bg-blue-600 text-white", border: "border-l-blue-600" }
      : style;
    // Retour de Cindy du 16/09 ("Bureau seul" / "Coachs seuls") : le badge
    // "Réunion" restait toujours "Réunion Bureau" (typeStyles.REUNION.label,
    // event-style.ts), même pour une réunion d'équipe ou "Coachs seuls" --
    // calculé ici plutôt que dans event-style.ts, qui ne connaît que
    // event_type, jamais team_id/restrictedAudience.
    const reunionLabel =
      event.event_type !== "REUNION"
        ? isPersonalTaskEvent
          ? "À faire"
          : style.label
        : event.teamId || event.targetTeamIds
          ? "Réunion d'équipe"
          : event.restrictedAudience === "COACHS"
            ? "Réunion Coachs"
            : "Réunion Bureau";
    // Retour de Cindy du 17/09 ("l'onglet Organisation n'est pas ouvert à
    // une semaine") : jusqu'ici seul LE prochain événement (nextEventId)
    // s'ouvrait tout seul -- désormais aligné sur la fenêtre de relance
    // automatique (J-7, cron/bureau-alerts) plutôt qu'un seuil arbitraire
    // différent, pour que la carte s'ouvre pile quand la relance existe
    // déjà. `|| event.id === nextEventId` garde le cas où le tout prochain
    // événement est plus loin qu'une semaine (creux de saison) : il doit
    // rester ouvert par défaut malgré tout, personne d'autre à montrer.
    // Retour de Cindy du 21/09 ("une fois un événement passé, les onglets
    // des organisations doivent se replier") : la comparaison n'avait
    // qu'une borne haute ("dans moins de 7 jours"), toujours vraie aussi
    // pour un événement déjà PASSÉ (différence négative, donc "≤ 7 jours"
    // par construction) -- l'onglet Organisation d'un match d'il y a un
    // mois restait donc ouvert par défaut indéfiniment. Bornée aussi en
    // bas (l'événement doit être à venir, pas déjà passé).
    const organisationDefaultOpen =
      isWithinReminderWindow(event.start_time) || event.id === nextEventId;
    const rsvpCounts = event.rsvpCounts;
    const hasRoster =
      rsvpCounts.present + rsvpCounts.absent + rsvpCounts.late + rsvpCounts.pending > 0;
    // Bug trouvé le 26/08 (retour de Cindy : "je ne peux pas me porter
    // volontaire pour l'arbitrage" sur un stage ciblant U13M via
    // "Équipes spécifiques") : cette liste ne regardait QUE event.teamId,
    // l'équipe unique d'un match classique — vide pour un événement à
    // équipes spécifiques (event.targetTeamIds, une liste), donc AUCUN
    // enfant n'y apparaissait jamais comme "concerné", même membre d'une
    // des équipes ciblées. Touchait RSVP, tâches et besoins d'organisation
    // à la fois, pour toutes les familles, sur tout événement à équipes
    // spécifiques.
    // Retour de Cindy du 13/09 ("Formation E-marque", Basile en tant que
    // joueur ET en tant que parent ne peuvent se mettre ni présent ni
    // absent) : même bug, cas encore non couvert par le correctif du
    // 26/08 -- event.teamId ET event.targetTeamIds tous deux vides encode
    // "Tous les groupes" (voir create-event-form.tsx), pas "personne n'est
    // concerné". Sans isClubWide, aucun des deux `||` ne matchait jamais,
    // laissant respondingPlayers vide pour TOUT LE MONDE sur ce type
    // d'événement -- exactement le même trou que celui déjà corrigé côté
    // Bureau/Coach (unionRoster, family-data.ts) pour les compteurs
    // agrégés, mais ici pour le bouton de réponse individuel.
    const isClubWideEvent =
      !event.teamId && (!event.targetTeamIds || event.targetTeamIds.length === 0);
    // Mêmes conditions que la route /api/event-participants.
    const showClubParticipants =
      !isBureau &&
      !event.cancelledAt &&
      isWholeClubEvent({
        teamId: event.teamId,
        targetTeamIds: event.targetTeamIds,
        targetProfileIds: event.targetProfileIds,
        eventType: event.event_type,
      });
    const respondingPlayers = rsvp
      ? rsvp.players.filter(
          (p) =>
            isClubWideEvent ||
            (event.teamId && p.teamIds.includes(event.teamId)) ||
            (event.targetTeamIds?.some((id) => p.teamIds.includes(id)) ?? false)
        )
      : [];
    const canManageEvent = canManageThisEvent(event);
    // Une famille voit tous ses enfants concernés (respondingPlayers peut
    // en contenir plusieurs). Un coach, lui, ne doit jamais voir le bouton
    // de ses coéquipiers — seulement le sien, quand il en a un sur cette
    // équipe précise : coachRsvpPlayers (page.tsx) porte tout l'effectif
    // des équipes coachées, pas seulement sa propre fiche. canManage sert
    // ici à distinguer les deux contextes (toujours faux côté famille).
    const rsvpVisiblePlayers = canManage
      ? respondingPlayers.filter((p) => p.id === selfPlayerId)
      : respondingPlayers;
    // Retour de Cindy du 20/09 ("le lien HelloAsso même si je n'ai pas
    // cliqué sur présent... le prix pas visible") : les événements payants
    // sont désormais en inscription libre (déclencheur
    // sync_paid_event_cotisation_on_rsvp, base de données) -- le bouton
    // "Payer" n'a de sens que pour qui est déjà inscrit (a répondu
    // présent, donc déjà dans event.paidParticipants) ; les autres ne
    // voient que le tarif, pour savoir combien ça coûte SI ils répondent
    // présent, sans lien de paiement à côté.
    const myPaidParticipation = event.isPaid
      ? rsvpVisiblePlayers.some((p) => event.paidParticipants?.some((pp) => pp.id === p.id))
      : false;
    // Différenciation visuelle par nature d'événement (direction
    // artistique validée le 2026-08-23) : un match officiel doit peser un
    // peu plus qu'un entraînement ordinaire, un tournoi doit sauter aux
    // yeux avant même d'être lu. Volontairement limité à la bordure/au
    // fond (jamais aux couleurs de texte à l'intérieur) : cette carte
    // porte beaucoup de contenu (RSVP, tâches, covoiturage...) partagé
    // sur les 4 espaces — un vrai fond sombre façon maquette aurait
    // demandé de recolorer chaque élément interne un par un, bien plus
    // risqué qu'un simple accent de bordure pour le même effet de lecture
    // rapide.
    const cardShellClass = eventCardShellClass(event, effectiveStyle, "upcoming");
    // Toujours utile plus bas (fanion "Spécial") même si le calcul de
    // cardShellClass ci-dessus est maintenant partagé.
    const isTournament = event.event_type === "TOURNAMENT";
    // Retour du Bureau (réunion du 04/11) : repliée par défaut UNIQUEMENT
    // côté Bureau (allowClubWide) -- toujours vrai (donc carte toujours
    // dépliée, comportement inchangé) pour Coach/Famille.
    const cardExpanded = !allowClubWide || expandedEventIds.has(event.id);
    // Retour du Bureau (réunion du 05/11, relayée par Cindy) : "sur
    // ordinateur, une ligne ou deux max" -- côté Bureau uniquement
    // (allowClubWide), date/heure et lieu/itinéraire rejoignent la ligne
    // badges/titre au lieu d'être forcés chacun sur leur propre ligne
    // pleine largeur (l'ancienne structure, voir plus bas pour Coach/
    // Famille) : beaucoup de blanc à droite sur un écran large sinon.
    // Extraits une seule fois ici (jamais dupliqués) pour être replacés
    // soit dans la ligne fusionnée, soit dans les blocs séparés d'origine.
    const dateRow = (
      <span className="flex items-center gap-1 whitespace-nowrap">
        {/* Bleu (retour de Cindy du 2026-08-23) : la petite icône
            calendrier se fondait dans le texte gris de la date. */}
        <CalendarDays className="h-4 w-4 text-navy" />
        {new Date(event.start_time).toLocaleString("fr-FR", {
          weekday: "short",
          day: "numeric",
          month: "short",
        })}
        , {formatEventTime(event.start_time, event.end_time)}
      </span>
    );
    // Retour de Cindy du 12/09 ("heure d'impact") : visuellement distincte
    // de l'heure de début (ambre plutôt que le gris neutre), affichée dès
    // qu'elle existe. Retour de Cindy du 28/10 : showsImpactTime en plus.
    const impactTimeRow = event.impactTime && showsImpactTime(event.event_type) && (
      <span className="flex items-center gap-1 font-semibold text-amber-700">
        <AlarmClock className="h-4 w-4" />
        {formatImpactTime(event.impactTime)}
      </span>
    );
    // Retour de Cindy du 19/10 ("le DOM/EXT se cherche dans la carte") +
    // 04/11 ("itinéraire à côté de Extérieur") : lieu/salle et Itinéraire
    // toujours groupés ensemble, qu'ils finissent sur la ligne fusionnée
    // (Bureau) ou leur propre ligne (Coach/Famille) -- jamais éclatés l'un
    // sans l'autre au hasard du retour à la ligne.
    const locationRow = (
      <>
        {!isMatchType(event.event_type) && (event.location || event.salle) && (
          <>
            {event.location && (
              <span className="flex items-center gap-1">
                <MapPin className="h-4 w-4" />
                {event.location}
              </span>
            )}
            {event.salle && <SalleBadge salle={event.salle} />}
          </>
        )}
        {isMatchType(event.event_type) && (
          <MatchVenue
            isHome={resolveIsHome(event)}
            salle={event.salle}
            location={event.location}
          />
        )}
        <ItineraryButton query={venueQuery(event)} />
      </>
    );
    // Retour de Cindy du 06/11 ("voir plus de détail ne se voit pas
    // beaucoup... couleur de leur événement respectif") : gris générique
    // jusqu'ici, invisible au milieu d'une carte déjà chargée en couleurs
    // -- reprend le texte coloré de la pastille du type (effectiveStyle.pill,
    // palette de marque déjà centralisée dans event-style.ts, jamais une
    // nouvelle couleur ici) plutôt que le badge, dont le texte passe en
    // blanc pour un type "solid" (Réunion) -- illisible sur fond blanc.
    const toggleColorClass = effectiveStyle.pill.match(/text-\S+/)?.[0] ?? "text-zinc-500";
    // Retour de Cindy du 12/11 (capture téléphone : "Ajouter le score",
    // code e-Marque et "Feuilles de match" jamais au même endroit d'une
    // carte à l'autre, coincés entre l'adversaire et la date) : sur
    // téléphone, ces actions vivent toutes ensemble sur une ligne en bas de
    // carte, toujours dans le même ordre ; inchangé dès sm:.
    const matchHasScore = event.teamScore != null && event.opponentScore != null;
    const matchScoreField = (
      <MatchScore
        eventId={event.id}
        teamScore={event.teamScore}
        opponentScore={event.opponentScore}
        canEdit={canManageEvent}
        onSaved={(teamScore, opponentScore) => updateLocalEventScore(event.id, teamScore, opponentScore)}
      />
    );
    // Match annulé (07/12) : ni score, ni e-Marque, ni feuille à remplir.
    const matchActions = isMatchType(event.event_type) && !event.cancelledAt && (
      <>
        {/* Retour du comptable de Cindy (30/10) : code e-Marque, matchs
            OFFICIELS à domicile uniquement -- saisi par le Bureau
            (allowClubWide), lecture seule ailleurs si déjà renseigné.
            En premier depuis le 20/11 (proposition du comptable). */}
        {event.event_type === "MATCH" && resolveIsHome(event) === true && (
          <MatchEmarqueCode
            eventId={event.id}
            code={event.emarqueCode}
            canEdit={allowClubWide}
            onSaved={(code) => updateLocalEventEmarqueCode(event.id, code)}
          />
        )}
        {!matchHasScore && matchScoreField}
        {/* Feuilles de match (12/11) : Bureau/Coach seulement. */}
        <MatchSheetsLink eventType={event.event_type} />
      </>
    );
    // Carte en mode résumé (proposition du comptable, retour de Cindy du
    // 20/11) : les mêmes pièces, rangées différemment selon l'écran --
    // grand écran : match, outils puis étiquettes, et en dessous date/lieu
    // puis compte à rebours ; téléphone : match + "Besoin non pourvu",
    // puis date, lieu, outils, et le type d'événement en petit à la fin.
    const typeBadge = (
      <span
        className={`flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${effectiveStyle.badge}`}
      >
        {effectiveStyle.solid && <Lock className="h-2.5 w-2.5 shrink-0" />}
        {reunionLabel}
      </span>
    );
    // Compte à rebours (retour de Cindy du 13/11).
    const countdownBadge = (isMatchType(event.event_type) || event.event_type === "TOURNAMENT") &&
      !event.cancelledAt && <MatchCountdown startTime={event.start_time} endTime={event.end_time} />;
    // "Besoins d'organisation en visuel" (retour de Cindy du 24/09) : même
    // prédicat que le calendrier Mois (needsOrganizing).
    const needBadge = needsOrganizing(event) && (
      <span className="flex w-fit items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-800">
        <AlertTriangle className="h-3 w-3 shrink-0" />
        Besoin non pourvu
      </span>
    );
    // "Événement payant" (retour de Cindy du 2026-08-25), tous les espaces.
    const paidBadge = event.isPaid && (
      <span className="flex w-fit items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-800">
        <Euro className="h-3 w-3" />
        Payant
      </span>
    );
    // Retour de Cindy du 06/11 : titre masqué quand il répète la pastille
    // ("ENTRAÎNEMENT" / "Entraînement").
    const titleNode = isMatchType(event.event_type) ? (
      <OpponentDisplay title={event.title} size="sm" />
    ) : (
      !isRedundantEventTitle(event.title, reunionLabel) && (
        <span className="font-semibold text-zinc-900">{event.title ?? style.label}</span>
      )
    );
    const toggleButton = (
      <button
        type="button"
        onClick={() => toggleEventExpanded(event.id)}
        className={`flex w-fit items-center gap-1 text-[11px] font-semibold hover:opacity-75 ${toggleColorClass}`}
      >
        {cardExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        {cardExpanded ? "Voir moins" : "Voir plus"} de détails
      </button>
    );

    return (
      <div key={event.id} className={`flex flex-col gap-2 ${cardShellClass}`}>
        {/* Retour de Cindy du 29/08 : les confettis (MatchResultCelebration)
            ne se déclenchaient que sur "Matchs & Résultats" (renderResultCard
            plus bas), qui ne montre QUE les matchs officiels (MATCH) — un
            match amical (FRIENDLY) gagné vit sous "Événements" et n'était
            donc jamais fêté. isMatchType couvre les deux ; hasCelebratedMatch
            (via resultKey) empêche un double déclenchement si ce même match
            apparaît aussi ailleurs. */}
        {isMatchType(event.event_type) && (
          <MatchResultCelebration
            resultKey={`${event.id}:${event.teamScore}-${event.opponentScore}`}
            isWin={isRecentWin(event)}
            enabled={celebrateWins}
          />
        )}
        {/* Fanion "Spécial" (retour de Cindy du 2026-08-24, item 6 du topo :
            "le tournoi exceptionnel doit sauter aux yeux") — s'ajoute à la
            bordure pointillée ci-dessus plutôt que de la remplacer, pour
            que l'effet reste lisible même en survol rapide de la liste. */}
        {isTournament && (
          <span className="absolute -top-2.5 right-3 flex items-center gap-1 rounded-full bg-ubac-yellow px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-navy shadow-sm">
            <Sparkles className="h-3 w-3" />
            Spécial
          </span>
        )}
        <div className="flex items-start justify-between gap-2">
          {/* min-w-0 : sans lui, le nom d'adversaire le plus long forçait
              toute la carte (et l'écran, en mobile) à déborder. */}
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
              {/* Retour de Cindy du 06/11 : nom d'équipe en bleu UBAC. */}
              <span className="text-xs font-semibold uppercase tracking-wide text-ubac-blue">
                {event.teamName}
              </span>
              {titleNode}
              {/* Score déjà saisi : une information, à côté de l'adversaire. */}
              {matchHasScore && matchScoreField}
              {/* Grand écran (capture du comptable) : outils, puis étiquettes. */}
              <span className="hidden sm:contents">
                {matchActions}
                {typeBadge}
                {needBadge}
                {paidBadge}
              </span>
            </div>
            <div className="hidden flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-500 sm:flex">
              {dateRow}
              {impactTimeRow}
              {locationRow}
              {countdownBadge}
            </div>
          </div>
          {canManageEvent && (
            // Retour de Cindy du 12/11 ("icônes trop grosses, pas assez en haut à
            // droite") : boutons 28px au lieu de 32px, icônes 14px, collés au
            // coin de la carte (marges négatives) -- même zone de clic utile.
            <div className="-mr-2 -mt-2 flex shrink-0 items-center">
              <button
                onClick={() => startEditingEvent(event)}
                title="Modifier"
                className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              {/* Retour de Cindy du 30/10 ("un créneau annulé, comité des
                  fêtes") : jamais vu avant comme une vraie suppression --
                  Réactiver si déjà annulé (un clic, pas de confirmation,
                  action réversible), sinon ouvre le motif obligatoire. */}
              {event.cancelledAt ? (
                <button
                  onClick={() => reactivateEvent(event)}
                  title="Réactiver l'événement"
                  className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  onClick={() => {
                    setCancelEventTarget(event);
                    setCancelReasonInput("");
                    setCancelError(null);
                  }}
                  title="Annuler l'événement"
                  className="flex h-7 w-7 items-center justify-center rounded-full text-red-400 hover:bg-red-50 hover:text-red-600"
                >
                  <Ban className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                onClick={() => {
                  setDeleteEventTarget(event);
                  setDeleteCollecteToo(false);
                  setDeleteSeriesScope("one");
                }}
                title="Supprimer"
                className="flex h-7 w-7 items-center justify-center rounded-full text-red-400 hover:bg-red-50 hover:text-red-600"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Téléphone (retour de Cindy du 20/11) : une idée par ligne --
            quand (avec le compte à rebours), où, les outils du match, puis
            le type d'événement en petit. Date et lieu sur leurs propres
            lignes pleine largeur (retour du 12/11 : coincés à côté des
            icônes, ils se coupaient en plein milieu). */}
        <div className="flex flex-col gap-1.5 sm:hidden">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-500">
            {dateRow}
            {impactTimeRow}
            {countdownBadge}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-500">{locationRow}</div>
          {isMatchType(event.event_type) && (
            <div className="flex flex-wrap items-center gap-2 empty:hidden">{matchActions}</div>
          )}
          {/* Étiquettes à la fin, comme sur grand écran (retour de Cindy du
              20/11 : "Besoin non pourvu" aussi, même sur téléphone). */}
          <div className="flex flex-wrap items-center gap-2">
            {typeBadge}
            {needBadge}
            {paidBadge}
          </div>
        </div>

        {/* Retour de Cindy du 30/10 : même emplacement/forme que le badge
            "Besoin non pourvu" plus bas (needsOrganizing), en rouge plutôt
            qu'ambre. Motif affiché juste en dessous. */}
        {event.cancelledAt && (
          <div className="flex flex-col gap-0.5">
            <span className="flex w-fit items-center gap-1 rounded-full bg-status-urgent/10 px-2 py-0.5 text-[10px] font-bold uppercase text-status-urgent-dark">
              <Ban className="h-3 w-3 shrink-0" />
              Annulé
            </span>
            {event.cancelledReason && (
              <p className="text-xs italic text-zinc-500">Motif : {event.cancelledReason}</p>
            )}
          </div>
        )}


        {/* Retour de Cindy du 06/11 ("parfois en bout de ligne, parfois au
            milieu... je le veux en bas de carte à gauche") : sorti de la
            ligne titre fusionnée (dateRow/locationRow juste au-dessus) où
            sa position dépendait du nombre de badges/date/lieu tenant sur
            la même ligne -- sur sa propre ligne pleine largeur, toujours
            au même endroit quel que soit le contenu au-dessus. */}
        {/* Événement annulé (retour de Cindy du 12/11) : plus rien à
            déplier -- présences et réponses n'ont plus de sens, le motif
            est déjà affiché au-dessus. */}

        {allowClubWide && !event.cancelledAt && toggleButton}

        {cardExpanded && (
          <>
        {/* Écrite par le coach/Bureau à la création ou la modification,
            mais jusqu'ici jamais réaffichée nulle part — une note comme
            "RDV 45 min avant, tenue blanche" partait dans le vide. */}
        {event.notes && (
          <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
            <StickyNote className="h-3.5 w-3.5 shrink-0 translate-y-0.5" />
            {event.notes}
          </p>
        )}

        {/* Consigne par personne pour les "Personnes spécifiques"/
            "Inclure aussi..." (retour de Cindy du 18/09, "préparer la
            salle pour l'un, ranger la salle pour l'autre") : distincte de
            `notes` ci-dessus (couleur/icône différentes) -- une ligne par
            personne ayant reçu une consigne, visible par quiconque voit
            déjà la carte (même règle que l'événement lui-même, la
            personne ciblée comprise). */}
        {event.targetProfileNotes && event.targetProfileNotes.length > 0 && (
          <div className="flex flex-col gap-1 rounded-lg bg-terracotta/10 px-2.5 py-2 text-xs text-terracotta-dark">
            {event.targetProfileNotes.map((n) => (
              <p key={n.id} className="flex items-start gap-1.5">
                <StickyNote className="h-3.5 w-3.5 shrink-0 translate-y-0.5" />
                <span>
                  <span className="font-semibold">{n.name} :</span> {n.note}
                </span>
              </p>
            ))}
          </div>
        )}

        {/* Retour de Cindy du 20/09 ("le prix pas visible... inscription
            libre") : tarif toujours visible pour qui voit la carte, à
            titre d'information -- personne n'est engagé tant qu'il n'a pas
            répondu présent. */}
        {event.isPaid && event.paidAmount != null && (
          <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
            <Euro className="h-3.5 w-3.5 shrink-0" />
            Tarif : {formatAmount(event.paidAmount)}
          </p>
        )}

        {/* Bouton "Payer" (retour de Cindy du 2026-08-25, restreint le
            20/09 à l'inscription libre) : accessible à qui voit la carte
            (Bureau/Coach/Famille — jamais côté Enfant, qui n'a que le
            badge "Payant" ci-dessus), pas seulement à canManageEvent —
            chaque famille paie elle-même, sans envoi groupé à faire à la
            main. N'apparaît plus que pour qui a déjà répondu présent (donc
            déjà dans la collecte) -- avant ça, seul le tarif ci-dessus est
            montré, jamais un lien de paiement pour quelqu'un qui n'a pas
            encore confirmé sa venue. */}
        {event.isPaid && event.paymentLink && myPaidParticipation && (
          <a
            href={event.paymentLink}
            target="_blank"
            rel="noreferrer"
            className="flex w-fit items-center gap-1.5 rounded-full bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-600"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            Payer via HelloAsso
          </a>
        )}

        {/* Qui est concerné par ce stage/événement payant (retour de Cindy
            du 2026-08-25) — distinct de "Qui sera là ?" plus bas, qui ne
            parle que de présence à cet événement précis. */}
        {event.isPaid && <PaidParticipantsList players={event.paidParticipants} />}

        {/* Présences (audit visuel du 12/11) : pastilles cliquables qui
            déplient les noms -- "Qui sera là ?" (30/08), "qui est
            absent ?" (11/09), "les joueurs en attente" (18/09), sans la
            seconde ligne qui répétait chaque chiffre. Un événement annulé
            n'affiche plus de présences du tout (le badge "Annulé" et le
            motif suffisent). */}
        {/* Total pour le Bureau (retour de Cindy du 19/11, question du
            comptable) : licenciés présents + accompagnants, ces derniers
            comptés une fois par famille. */}
        {event.askCompanions && event.companionsTotal !== undefined && !event.cancelledAt && (
          <CompanionsSummary
            eventTitle={event.title ?? "événement"}
            eventStart={event.start_time}
            presentCount={rsvpCounts.present}
            companionsTotal={event.companionsTotal}
            families={event.companionsFamilies ?? []}
          />
        )}
        {/* Événement tout le club, hors Bureau : "Qui sera là ?" remplace les
            pastilles, qui ne comptaient que les équipes du coach, sans aucun
            nom (07/12). */}
        {showClubParticipants && <ClubParticipants eventId={event.id} />}
        {hasRoster && !event.cancelledAt && !showClubParticipants && (
          <RsvpAttendance
            counts={rsvpCounts}
            presentPlayers={event.presentPlayers ?? []}
            absentPlayers={event.absentPlayers ?? []}
            pendingPlayers={event.pendingPlayers ?? []}
            eventId={event.id}
            canManage={canManageEvent}
            onStatusChange={(p, previousStatus, newStatus) =>
              updateLocalRsvpStatus(event.id, p.id, p.firstName ?? "", previousStatus, newStatus, p.lastName)
            }
          />
        )}

        {/* Plus d'appel express ici pour une équipe gérée : le coach ne
            répond pas à la place des familles, il leur demande de le
            faire depuis sa carte d'événement (Organisation & Bilan).
            Mais sur une équipe qu'il ne gère pas (ex. sa propre équipe de
            joueur), personne d'autre ne répond pour lui : il doit voir
            son propre bouton, comme n'importe quel joueur.
            Audit du 30/09 ("équipes sœurs") : !event.readOnlyExternal en
            plus, symétrique du bloc Organisation juste plus bas -- même
            rempart de sécurité supplémentaire (rsvpVisiblePlayers est déjà
            normalement vide sur un match sœur, mais readOnlyExternal
            garantit qu'aucun bouton de réponse n'apparaît jamais dessus). */}
        {!canManageEvent && !event.readOnlyExternal && !event.cancelledAt && rsvpVisiblePlayers.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-zinc-100 pt-2">
            {rsvpVisiblePlayers.map((p) => {
              const playerStatus =
                rsvp?.statusByKey[`${event.id}:${p.id}`] ?? "PENDING";
              return (
                <div key={p.id} className="flex flex-wrap items-center gap-2">
                  {rsvpVisiblePlayers.length > 1 && (
                    <span className="min-w-0 truncate text-xs font-medium text-zinc-500">
                      {p.name}
                    </span>
                  )}
                  {/* Plus de pastille "Présent/Absent" séparée à côté des
                      boutons : le bouton actif (RsvpButtons) porte déjà
                      cette information, la répéter juste à côté faisait
                      doublon (retour de Cindy du 2026-08-20). */}
                  <RsvpButtons
                    eventId={event.id}
                    playerId={p.id}
                    currentStatus={playerStatus}
                    onStatusChange={(previousStatus, newStatus) =>
                      updateLocalRsvpStatus(event.id, p.id, p.name, previousStatus, newStatus)
                    }
                    companionsFamilyIds={
                      event.askCompanions && event.event_type === "OTHER"
                        ? Array.from(
                            new Set([
                              ...rsvpVisiblePlayers.map((x) => x.id),
                              ...(event.companionsFamilyIds ?? []),
                            ])
                          )
                        : undefined
                    }
                  />
                </div>
              );
            })}
            {/* "Combien de personnes vous accompagnent ?" (retour de Cindy du
                19/11) : un seul compteur pour la famille, dès qu'au moins un
                de ses licenciés est présent. */}
            {event.askCompanions &&
              event.event_type === "OTHER" &&
              (() => {
                const familyIds = new Set([
                  ...rsvpVisiblePlayers.map((p) => p.id),
                  ...(event.companionsFamilyIds ?? []),
                ]);
                const presentIds = (event.presentPlayers ?? [])
                  .map((p) => p.id)
                  .filter((id) => familyIds.has(id));
                if (presentIds.length === 0) return null;
                const initial = Math.max(0, ...presentIds.map((id) => event.companionsByPlayerId?.[id] ?? 0));
                return (
                  <EventCompanionsField
                    key={`${event.id}:companions`}
                    eventId={event.id}
                    presentPlayerIds={presentIds}
                    initialValue={initial}
                    onSaved={(value) => setLocalCompanions(event.id, presentIds, value)}
                    familyPlayerIds={[...familyIds]}
                    presentNames={(event.presentPlayers ?? [])
                      .filter((p) => familyIds.has(p.id))
                      .map((p) => (p.firstName ? formatFirstName(p.firstName) : ""))
                      .filter(Boolean)}
                  />
                );
              })()}
          </div>
        )}

        {/* Rôles et covoiturage : mêmes données, même composant que les
            onglets Organisation / Prochains Événements — pas une version
            allégée propre au calendrier, pour ne jamais afficher deux
            vérités différentes du même trajet. Condition par ÉVÉNEMENT
            (canManageEvent), pas par instance entière (canManage) : un
            coach qui gère au moins une équipe voyait ce bloc disparaître
            partout, y compris sur les matchs d'une équipe où il n'est que
            joueur — alors que Bureau/Coach n'ont un onglet Organisation
            dédié que pour les équipes qu'ils gèrent réellement, jamais
            pour celles où ils ne sont que joueur. MatchTasksPanel se
            masque déjà tout seul s'il n'y a ni rôle ni covoiturage
            applicable : pas besoin d'un filtre par type d'événement en
            plus pour un "Événement club" pourtant organisé. L'entraînement
            reste l'exception explicite ci-dessous. */}
        {/* MatchTasksPanel (Maillots/Table de marque, ancien système) et
            VolunteerNeedsPanel (Besoins d'organisation, nouveau système)
            regroupés sous un seul titre "Organisation" plutôt que deux
            encarts séparés qui répétaient la même idée visuellement
            (retour de Cindy du 2026-08-20). Chacun garde son mode `bare`
            (sans cadre ni titre propres) et reste responsable de sa
            propre visibilité (roles/showCarpool pour l'un, needs pour
            l'autre) — la boîte partagée ne s'affiche donc que si l'un des
            deux a quelque chose à montrer. Règle explicite de Cindy du
            2026-08-24 : un entraînement ne montre JAMAIS cet onglet, sur
            aucun espace, même si un rôle/besoin lui est un jour rattaché
            en base — la carte entraînement doit rester sobre par
            construction, pas juste par absence de données.
            Retour de Cindy du 30/09 ("un Séniors M1 doit pouvoir se
            proposer à l'e-marque ou la buvette de Séniors M2") :
            event.volunteeringOpen rouvre cette carte pour une paire sœur
            précisément (jamais pour le toggle "Matchs officiels du club",
            qui ne porte jamais ce champ) -- canManage reste false plus bas
            (VolunteerNeedsPanel/MatchOfficialsPanel), donc "je me propose"
            seulement, jamais la gestion complète. Le bouton Présent/Absent
            juste au-dessus reste lui strictement gardé par
            !event.readOnlyExternal, inchangé. */}
        {/* Retour du Bureau du 04/11 ("U9 Mixte, un seul coach") : un
            entraînement explicitement ouvert (event.openToClubHelpers,
            voir create-event-form.tsx) lève l'exclusion habituelle UNIQUEMENT
            pour le besoin Accompagnement -- jamais MatchTasksPanel/
            MatchOfficialsPanel, ni un autre besoin, voir isTrainingOpenToHelpers
            ci-dessous. */}
        {/* Événement annulé (07/12) : plus rien à organiser, ni ici ni dans
            la branche Bureau/Coach plus bas. Les inscriptions restent en
            base et réapparaissent si l'événement est réactivé. */}
        {!canManageEvent &&
          !event.cancelledAt &&
          (!event.readOnlyExternal || event.volunteeringOpen || event.officialsVolunteeringOpen) &&
          (event.event_type !== "TRAINING" || event.openToClubHelpers) &&
          event.event_type !== "REUNION" &&
          (() => {
          const isTrainingOpenToHelpers = event.event_type === "TRAINING" && event.openToClubHelpers;
          // Match d'une autre équipe ouvert via "Matchs officiels du club"
          // (13/11) : SEULEMENT l'Organisation match à domicile.
          const officialsOnly = Boolean(
            event.readOnlyExternal && !event.volunteeringOpen && event.officialsVolunteeringOpen
          );
          if (officialsOnly) {
            if (!isHomeMatch(event) || event.cancelledAt) return null;
            if (!clubOfficialsByEventId) {
              return <div className="mt-3 h-11 animate-pulse rounded-2xl bg-zinc-100" />;
            }
            return (
              <OrganisationCard defaultOpen={false} variant="terracotta">
                <MatchOfficialsPanel
                  eventId={event.id}
                  eventTitle={event.title ?? "événement"}
                  startTime={event.start_time}
                  teamId={event.teamId}
                  assignments={clubOfficialsByEventId[event.id] ?? emptyMatchOfficials}
                  canManage={false}
                />
              </OrganisationCard>
            );
          }
          const roles = isTrainingOpenToHelpers ? [] : rolesForEventType(eventRoles, event.event_type);
          const hasTasks = !isTrainingOpenToHelpers && (roles.length > 0 || shouldOfferCarpool(event));
          const needsRaw = volunteerNeedsByEventId[event.id] ?? emptyVolunteerNeeds;
          const needs = isTrainingOpenToHelpers
            ? needsRaw.filter((n) => n.roleCode === ACCOMPAGNEMENT_ROLE_CODE)
            : needsRaw;
          const hasNeeds = needs.length > 0;
          // "Organisation match à domicile" (retour de Cindy du 17/09) :
          // match officiel/amical à domicile seulement, jamais tournoi
          // (isMatchType exclut déjà TOURNAMENT) ni un match à l'extérieur.
          // event.isHome ?? parseMatchTitle(...).isHome -- même repli que
          // week-strip-banner.tsx/OpponentDisplay : la colonne events.is_home
          // reste souvent null (matchs synchronisés FFBB), le badge "DOM/EXT"
          // affiché juste au-dessus vient déjà de ce même repli sur le titre.
          const isHomeMatchEvent = isHomeMatch(event);
          // Retour de Cindy du 16/09 : tant que /api/event-organisation n'a
          // pas répondu, on ne sait pas encore si cet événement aura des
          // besoins bénévoles (hasTasks, lui, ne dépend que du type
          // d'événement -- connu tout de suite) -- masquer la carte
          // maintenant referait apparaître le bandeau "Organisation" d'un
          // coup une fois les données arrivées, pile ce qu'on veut éviter.
          // Un simple bloc au repos à la place, avec un pourtour identique
          // à l'en-tête repliée pour ne quasiment rien faire bouger une
          // fois résolu.
          if (organisationLoading) {
            return <div className="mt-3 h-11 animate-pulse rounded-2xl bg-zinc-100" />;
          }
          if (!hasTasks && !hasNeeds && !isHomeMatchEvent) return null;
          return (
            <>
              {(hasTasks || hasNeeds) && (
                <OrganisationCard defaultOpen={organisationDefaultOpen}>
                  {hasTasks && (
                    <MatchTasksPanel
                      eventId={event.id}
                      eventDate={event.start_time}
                      // rsvpVisiblePlayers plutôt que [] (audit du 31/08) :
                      // vide, l'affichage optimiste d'un engagement montrait un
                      // nom blanc jusqu'au prochain rafraîchissement temps réel
                      // — myPlayerIds ci-dessous vient déjà de ce même tableau,
                      // donc aucun risque d'exposer plus que "SA propre fiche".
                      roster={rsvpVisiblePlayers}
                      // rsvpVisiblePlayers, pas respondingPlayers : un coach
                      // qui gère au moins une équipe (canManage) mais pas
                      // celle-ci (!canManageEvent) ne doit voir que SA propre
                      // fiche ici, pas tout l'effectif de l'équipe.
                      // respondingPlayers contient tout le roster côté Coach
                      // (coachRsvpPlayers, page.tsx) — l'utiliser tel quel
                      // ferait écrire volunteer()/reserve() sur
                      // myPlayerIds[0], c'est-à-dire un coéquipier arbitraire,
                      // pas le coach lui-même.
                      myPlayerIds={rsvpVisiblePlayers.map((p) => p.id)}
                      canAssignAnyone={false}
                      initialTasks={tasksByEventId[event.id] ?? emptyEventTasks}
                      initialCarpool={carpoolByEventId[event.id] ?? emptyCarpool}
                      roles={roles}
                      showCarpool={shouldOfferCarpool(event)}
                      bare
                    />
                  )}
                  {hasNeeds && (
                    <VolunteerNeedsPanel
                      eventId={event.id}
                      needs={needs}
                      myPlayerIds={rsvpVisiblePlayers.map((p) => p.id)}
                      canManage={false}
                      bare
                    />
                  )}
                </OrganisationCard>
              )}
              {isHomeMatchEvent && (
                <OrganisationCard defaultOpen={organisationDefaultOpen} variant="terracotta">
                  <MatchOfficialsPanel
                    eventId={event.id}
                    eventTitle={event.title ?? "événement"}
                    startTime={event.start_time}
                    teamId={event.teamId}
                    assignments={matchOfficialRolesByEventId[event.id] ?? emptyMatchOfficials}
                    canManage={false}
                  />
                </OrganisationCard>
              )}
            </>
          );
        })()}
        {/* Retour de Cindy du 16/09 ("Réunion Bureau" puis "Réunion
            d'équipe") : le bouton Présent/Absent n'existait jusqu'ici que
            pour répondre pour AUTRUI (son enfant) -- jamais pour soi-même
            en tant que personne qui gère l'événement (canManageEvent=true
            ici, branche !canManageEvent plus haut jamais atteinte).
            selfPlayerId (propre fiche joueur de qui consulte) est fourni
            aussi bien côté Bureau (bureauRoster) que côté Coach (son
            propre profil joueur, coach-view.tsx) -- rsvpVisiblePlayers,
            déjà filtré sur selfPlayerId dès que canManage est vrai (voir
            plus haut), garantit en plus que cette fiche fait bien partie
            du roster de CET événement précis : sans ce garde-fou, un
            membre du Bureau qui a par ailleurs sa propre fiche joueur sur
            l'équipe A pourrait se voir proposer "Ta présence" sur une
            Réunion d'équipe B, sans aucun rapport.
            Retour de Cindy du 30/09 ("Octobre Rose... doit fonctionner pour
            tous les membres peu importe leur rôle") : élargi de
            `event.event_type === "REUNION"` à isClubWideEvent -- une
            Réunion est de toute façon TOUJOURS club entier (team_id ET
            targetTeamIds vides, voir sa création), donc ce changement ne
            change rien pour elle ; il capture en plus tout autre événement
            "tout le club" (ex. type OTHER, "Save the date... OCTOBRE
            ROSE"), qui n'avait jusqu'ici cette carte QUE pour répondre pour
            un enfant (branche !canManageEvent), jamais pour soi-même.
            TRAINING exclu par prudence (règle du 24/08 : un entraînement ne
            montre jamais cette carte), même si un entraînement club entier
            n'existe pas en pratique. Placé AVANT "Organisation" ci-dessous
            (retour de Cindy du 30/09, "faire comme les autres cartes, que
            tout se ressemble") : même ordre et même style (RsvpButtons nu
            dans un simple "border-t", sans libellé "Ta présence" ni cadre
            distinct) que la branche !canManageEvent juste au-dessus. */}
        {canManageEvent &&
          isClubWideEvent &&
          event.event_type !== "TRAINING" &&
          selfPlayerId &&
          rsvpVisiblePlayers.length > 0 &&
          (() => {
          const selfStatus = event.presentPlayers?.some((p) => p.id === selfPlayerId)
            ? "PRESENT"
            : event.absentPlayers?.some((p) => p.id === selfPlayerId)
              ? "ABSENT"
              : "PENDING";
          const selfName =
            event.presentPlayers?.find((p) => p.id === selfPlayerId)?.firstName ??
            event.absentPlayers?.find((p) => p.id === selfPlayerId)?.firstName ??
            "";
          return (
            <div className="flex flex-col gap-2 border-t border-zinc-100 pt-2">
              <RsvpButtons
                eventId={event.id}
                playerId={selfPlayerId}
                currentStatus={selfStatus}
                onStatusChange={(previousStatus, newStatus) =>
                  updateLocalRsvpStatus(event.id, selfPlayerId, selfName, previousStatus, newStatus)
                }
              />
              {event.askCompanions &&
                event.event_type === "OTHER" &&
                (event.presentPlayers ?? []).some((p) => p.id === selfPlayerId) &&
                (() => {
                  // Même compteur que la famille (ses enfants), jamais un
                  // deuxième -- retour de Cindy du 19/11.
                  const familyIds = new Set([selfPlayerId, ...(event.companionsFamilyIds ?? [])]);
                  const present = (event.presentPlayers ?? []).filter((p) => familyIds.has(p.id));
                  return (
                    <EventCompanionsField
                      key={`${event.id}:companions`}
                      eventId={event.id}
                      presentPlayerIds={present.map((p) => p.id)}
                      familyPlayerIds={[...familyIds]}
                      initialValue={Math.max(0, ...present.map((p) => event.companionsByPlayerId?.[p.id] ?? 0))}
                      presentNames={present
                        .map((p) => (p.firstName ? formatFirstName(p.firstName) : ""))
                        .filter(Boolean)}
                    />
                  );
                })()}
            </div>
          );
        })()}
        {/* Même boîte "Organisation" rétractable que la branche
            !canManageEvent ci-dessus — elle en était encore dépourvue
            (juste "Besoins d'organisation" nu, sans repli), alors que
            c'est justement la vue Bureau/Coach qui gère l'événement,
            probablement la plus consultée (retour de Cindy du
            2026-08-21 : "dans le bureau aussi il y en a"). Même règle
            "jamais sur un entraînement" que ci-dessus (retour de Cindy du
            2026-08-24), SAUF le besoin Accompagnement sur un entraînement
            ouvert (event.openToClubHelpers, retour du Bureau du 04/11) --
            voir isTrainingOpenToHelpers plus bas, jamais MatchTasksPanel ni
            "Ajouter un besoin" dans ce cas. Ni entraînement (hors ce cas)
            ni Réunion (retour de Cindy du 16/09) : une réunion Bureau n'a
            ni maillots/goûter ni besoin bénévole à gérer. */}
        {canManageEvent &&
          !event.cancelledAt &&
          (event.event_type !== "TRAINING" || event.openToClubHelpers) &&
          event.event_type !== "REUNION" &&
          (() => {
          const isTrainingOpenToHelpers = event.event_type === "TRAINING" && event.openToClubHelpers;
          return (
          <OrganisationCard defaultOpen={organisationDefaultOpen}>
            {organisationLoading ? (
              // Retour de Cindy du 16/09 : cette carte s'affiche toujours
              // (même sans besoin, qui gère l'événement peut en ajouter
              // un) -- seul son contenu dépend de /api/event-organisation,
              // jamais sa présence. Un skeleton à la place du panneau
              // plutôt que de faire croire à "aucun besoin" pendant ce
              // court instant.
              <div className="h-16 animate-pulse rounded-xl bg-zinc-100" />
            ) : (
              <>
                {/* Retour de Cindy du 24/09 ("le coach des Séniors M et
                    Séniors M-1 ne voit pas apparaître les besoins en
                    covoiturage pour les matchs extérieur") : ce panneau
                    n'incluait jusqu'ici que VolunteerNeedsPanel -- jamais
                    MatchTasksPanel (Maillots/Table de marque ET
                    Covoiturage & trajet), contrairement à la branche
                    !canManageEvent juste au-dessus et à CoachNextMatchCard
                    ("Prochain match", même carte). Un coach qui gère son
                    équipe voyait donc son propre match à l'extérieur sans
                    jamais la moindre trace de covoiturage en parcourant le
                    calendrier -- uniquement visible sur LE tout prochain
                    match (CoachNextMatchCard), jamais au-delà. roster/
                    myPlayerIds repris de CoachNextMatchCard : le roster
                    complet de l'équipe (respondingPlayers, pas
                    rsvpVisiblePlayers qui se limite à sa propre fiche) et
                    canAssignAnyone pour que le coach affecte maillots/
                    goûter à n'importe quel joueur, pas seulement lui-même. */}
                {!isTrainingOpenToHelpers && (
                  <MatchTasksPanel
                    eventId={event.id}
                    eventDate={event.start_time}
                    roster={respondingPlayers}
                    myPlayerIds={selfPlayerId ? [selfPlayerId] : []}
                    canAssignAnyone
                    initialTasks={tasksByEventId[event.id] ?? emptyEventTasks}
                    initialCarpool={carpoolByEventId[event.id] ?? emptyCarpool}
                    roles={rolesForEventType(eventRoles, event.event_type)}
                    showCarpool={shouldOfferCarpool(event)}
                    bare
                  />
                )}
                <VolunteerNeedsPanel
                eventId={event.id}
                needs={
                  isTrainingOpenToHelpers
                    ? (volunteerNeedsByEventId[event.id] ?? emptyVolunteerNeeds).filter(
                        (n) => n.roleCode === ACCOMPAGNEMENT_ROLE_CODE
                      )
                    : (volunteerNeedsByEventId[event.id] ?? emptyVolunteerNeeds)
                }
                myPlayerIds={[]}
                canManage
                canAddNeed={!isTrainingOpenToHelpers}
                bare
                onNeedAdded={(n) =>
                  notifyNewVolunteerNeed(createClient(), {
                    eventId: event.id,
                    eventTitle: event.title,
                    startTime: event.start_time,
                    teamId: event.teamId,
                    targetTeamIds: event.targetTeamIds,
                    ...n,
                  })
                }
                />
              </>
            )}
          </OrganisationCard>
          );
        })()}
        {canManageEvent &&
          event.event_type !== "TRAINING" &&
          event.event_type !== "REUNION" &&
          !organisationLoading &&
          isHomeMatch(event) && (
            <OrganisationCard defaultOpen={organisationDefaultOpen} variant="terracotta">
              <MatchOfficialsPanel
                eventId={event.id}
                eventTitle={event.title ?? "événement"}
                startTime={event.start_time}
                teamId={event.teamId}
                assignments={matchOfficialRolesByEventId[event.id] ?? emptyMatchOfficials}
                canManage
              />
            </OrganisationCard>
          )}
          </>
        )}
      </div>
    );
  }

  // Carte dédiée à un match déjà joué, volontairement plus légère que
  // renderEventCard : pas de compteurs de présence, pas de bouton
  // Présent/Absent, pas de répartition covoiturage/goûter — tout ça n'a
  // plus de sens une fois le match passé. Seuls restent l'essentiel (contre
  // qui, le score) et, pour qui gère l'équipe, de quoi corriger une
  // erreur de saisie après coup.
  function renderResultCard(event: AdminUpcomingEvent) {
    if (isExemptMatch(event.event_type, event.title)) return renderExemptCard(event);
    const style = styleFor(event.event_type);
    const canManageEvent = canManageThisEvent(event);
    // Les vues Résultats/Matchs officiels montrent désormais toute la
    // saison, match à venir compris (voir seasonListEvents) : le bouton
    // "Ajouter le score" ne doit s'afficher qu'une fois le match
    // réellement joué, jamais avant.
    const alreadyPlayed = hasAlreadyStarted(event.start_time);
    // Même logique d'accent que renderEventCard ci-dessus (direction
    // artistique du 2026-08-23), gardée cohérente entre "à venir" et
    // "résultats" pour ne pas avoir deux traitements différents du même
    // match selon l'onglet où on le regarde.
    // Retour de Cindy du 13/11 ("un peu de fun") : bande de gauche verte pour
    // une victoire, rouge pour une défaite, dès que le score est saisi.
    const hasResult =
      alreadyPlayed && !event.cancelledAt && event.teamScore !== null && event.opponentScore !== null;
    const resultBorder = hasResult
      ? (event.teamScore as number) > (event.opponentScore as number)
        ? "border-l-emerald-500"
        : (event.teamScore as number) < (event.opponentScore as number)
          ? "border-l-red-500"
          : style.border
      : style.border;
    const cardShellClass = eventCardShellClass(event, { border: resultBorder }, "result");

    // Retour de Cindy du 06/11 ("les cartes dans Matchs officiels ne sont
    // pas toutes comme demandées") : un match déjà joué passe par CETTE
    // fonction (jamais renderEventCard, voir son appelant plus bas,
    // hasAlreadyStarted) -- jusqu'ici jamais compactée comme
    // renderEventCard, même dans l'onglet "Matchs officiels" où les deux
    // se côtoient. Même patron qu'au-dessus : contenu extrait une seule
    // fois, fusionné sur une ligne côté Bureau (allowClubWide), inchangé
    // (chacun sur sa propre ligne) côté Coach/Famille.
    const timeRow = (
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-zinc-500">
        <span className="flex items-center gap-1">
          <Clock className="h-3 w-3 shrink-0" />
          {formatEventTime(event.start_time, event.end_time)}
        </span>
        {/* Retour de Cindy du 12/09 ("heure d'impact") : même principe
            que renderEventCard plus haut (showsImpactTime ajouté le
            28/10, sans effet concret ici -- une carte Résultat n'existe
            déjà que pour un MATCH, jamais un entraînement, mais garde
            la même garde-fou que partout ailleurs). */}
        {event.impactTime && showsImpactTime(event.event_type) && (
          <span className="flex items-center gap-1 font-semibold text-amber-700">
            <AlarmClock className="h-3 w-3 shrink-0" />
            {formatImpactTime(event.impactTime)}
          </span>
        )}
      </span>
    );
    // Retour de Cindy du 19/10 ("sous la date et l'heure, partout") :
    // Domicile/Extérieur fusionné avec le lieu -- cette vue est toujours
    // un match (MATCH/FRIENDLY).
    const venueRow = (
      <span className="flex flex-wrap text-xs text-zinc-500">
        <MatchVenue
          isHome={resolveIsHome(event)}
          salle={event.salle}
          location={event.location}
          size="sm"
        />
      </span>
    );
    // Match annulé (07/12) : ni score à saisir, ni "À venir", ni e-Marque.
    const scoreOrUpcoming = event.cancelledAt ? null : alreadyPlayed ? (
      <MatchScore
        eventId={event.id}
        teamScore={event.teamScore}
        opponentScore={event.opponentScore}
        canEdit={canManageEvent}
        onSaved={(teamScore, opponentScore) =>
          updateLocalEventScore(event.id, teamScore, opponentScore)
        }
      />
    ) : (
      <span className="w-fit rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-semibold text-zinc-400">
        À venir
      </span>
    );
    const emarqueField = !event.cancelledAt && event.event_type === "MATCH" && resolveIsHome(event) === true && (
      <MatchEmarqueCode
        eventId={event.id}
        code={event.emarqueCode}
        canEdit={allowClubWide}
        onSaved={(code) => updateLocalEventEmarqueCode(event.id, code)}
      />
    );

    return (
      <div key={event.id} className={`flex flex-col gap-1.5 ${cardShellClass}`}>
        {alreadyPlayed && (
          <MatchResultCelebration
            resultKey={`${event.id}:${event.teamScore}-${event.opponentScore}`}
            isWin={isRecentWin(event)}
            enabled={celebrateWins}
          />
        )}
        {/* Retour de Cindy du 2026-08-22 : reprend le visuel déjà en place
            pour "Prochains événements" (team-card.tsx) plutôt qu'un
            nouveau traitement — date en badge bleu bien visible en haut à
            droite, heure et lieu sur leur propre ligne avec icône, au lieu
            de tout reléguer dans un texte gris pâle qu'il fallait deviner
            ou aller chercher dans "Modifier". */}
        <div className="flex items-start justify-between gap-2">
          {/* min-w-0 indispensable ici : sans lui, un flex-item garde par
              défaut sa largeur de contenu maximale (min-width: auto), donc
              le nom de l'adversaire le plus long forçait toute la carte —
              et la page entière en mobile — à déborder à droite. */}
          <div
            className={
              allowClubWide
                ? "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5"
                : "flex min-w-0 flex-col gap-1.5"
            }
          >
            <span className="min-w-0 truncate text-xs font-semibold uppercase tracking-wide text-ubac-blue">
              {event.teamName}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${style.badge}`}
              >
                {style.label}
              </span>
              {/* Retour de Cindy du 30/10 : un match annulé avant d'avoir
                  été joué atterrit ici une fois sa date passée (plus de
                  bouton ici, voir renderEventCard pour Annuler/
                  Réactiver). */}
              {event.cancelledAt && (
                <span className="flex items-center gap-1 rounded-full bg-status-urgent/10 px-2 py-0.5 text-[10px] font-bold uppercase text-status-urgent-dark">
                  <Ban className="h-3 w-3 shrink-0" />
                  Annulé
                </span>
              )}
            </span>
            <OpponentDisplay title={event.title} size="sm" />
            {allowClubWide && (
              <>
                {timeRow}
                {venueRow}
                {scoreOrUpcoming}
                {emarqueField}
                <MatchSheetsLink eventType={event.event_type} />
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <span className="whitespace-nowrap text-xs font-bold text-ubac-blue">
              {new Date(event.start_time).toLocaleDateString("fr-FR", {
                day: "numeric",
                month: "short",
              })}
            </span>
            {/* Retour de Cindy du 21/09 ("une erreur pourrait être commise")
                : pas de bouton Supprimer ici -- ces matchs viennent de la
                synchro FFBB, les effacer par erreur n'a rien d'anodin
                (contrairement à "Modifier", gardé pour corriger un score).
                Toujours possible de vraiment les supprimer depuis le
                Calendrier normal si un jour il le faut vraiment. */}
            {canManageEvent && (
              <button
                onClick={() => startEditingEvent(event)}
                title="Modifier"
                className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600"
              >
                <Pencil className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {!allowClubWide && (
          <>
            {timeRow}
            {venueRow}
            {scoreOrUpcoming}
            {emarqueField}
                <MatchSheetsLink eventType={event.event_type} />
          </>
        )}
      </div>
    );
  }

  // Une carte à part, pas une simple ligne : un anniversaire est traité
  // comme un événement à part entière du fil chronologique du jour
  // (ex-encart "Anniversaires de la semaine", supprimé — voir
  // nearBirthdays). Même gabarit que renderEventCard (arrondi, bordure de
  // couleur à gauche, ombre légère) pour s'intégrer au même fil sans
  // détonner, coloré rose/festif pour rester identifiable au premier coup
  // d'œil.
  // celebrate (retour de Cindy du 13/11) : le jour J, côté Coach / Famille
  // seulement -- "Joyeux anniversaire !" et confettis une fois par jour.
  function renderBirthdayCard(member: BirthdaySource, celebrate = false) {
    return (
      <div
        key={`bday-${member.id}`}
        className={`flex items-center gap-3 rounded-2xl border p-4 shadow-sm border-l-4 border-l-pink-400 ${
          celebrate ? "border-pink-200 bg-gradient-to-r from-pink-100 via-pink-50 to-ubac-yellow/20" : "border-pink-100 bg-pink-50/60"
        }`}
      >
        {celebrate && <BirthdayCelebration celebrationKey={`${toKey(selectedDate)}-${member.id}`} />}
        {celebrate ? (
          <span className="flex h-10 w-10 shrink-0 animate-ubac-float items-center justify-center rounded-full bg-pink-500 text-white shadow-sm">
            <Cake className="h-5 w-5" />
          </span>
        ) : (
          <PartyPopper className="h-5 w-5 shrink-0 text-pink-500" />
        )}
        <div className="flex flex-col gap-1">
          <span className="w-fit rounded-full bg-pink-100 px-2 py-0.5 text-[10px] font-bold uppercase text-pink-700">
            {celebrate ? "Joyeux anniversaire !" : "Anniversaire"}
          </span>
          <span className="font-semibold text-zinc-900">
            {formatFirstName(member.firstName)}{" "}
            <span className="font-bold uppercase">{formatLastName(member.lastName)}</span>
            {member.category ? (
              <span className="font-normal text-zinc-500"> · {member.category}</span>
            ) : null}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full max-w-full min-w-0 flex-col gap-4">
      {/* Retour de Cindy du 09/11 ("les équipes doivent être sous les
          espaces, pas après Créer un événement/le mois") : le même
          sélecteur qu'avant (TeamSelectorPills, jamais le dropdown Bureau --
          voir isBureau ci-dessous), simplement sorti de la barre d'outils et
          placé en premier. L'encart jaune clair (même gabarit que le
          bandeau du sélecteur d'espace juste au-dessus, dashboard-
          tabs.tsx) vit directement dans TeamSelectorPills (retour de
          Cindy, "cette présentation doit aussi se faire sur toutes les
          pages concernées") -- pas de wrapper à dupliquer ici. Jamais pour
          le Bureau : il voit déjà tout le club par construction, "mes
          équipes" n'a pas de sens ici -- son propre filtre (dropdown,
          toutes les équipes du club) reste lui à sa place habituelle, plus
          bas, inchangé. */}
      {/* Retour de Cindy du 18/11 ("plusieurs enfants, que ce soit simple") :
          les VRAIES équipes (rôle Joueur / Coach) en pastilles seulement s'il
          y en a plusieurs ; une équipe sœur (consultation seule, sans rôle,
          ex. U13M-2 pour un joueur de U13M) n'est plus une pastille aussi
          visible que la sienne -- juste un lien discret "Voir aussi U13M-2". */}
      {!forcedView && !isBureau && resultsTeams && resultsTeams.length > 1 && (() => {
        const ownTeams = sortedResultsTeams.filter((t) => t.role);
        const sisterTeams = sortedResultsTeams.filter((t) => !t.role);
        if (ownTeams.length === 0) {
          return (
            <TeamSelectorPills
              teams={sortedResultsTeams}
              activeId={activeResultsTeamIdResolved}
              onSelect={setActiveResultsTeamId}
            />
          );
        }
        const activeSister = sisterTeams.find((t) => t.id === activeResultsTeamIdResolved);
        const backTo = ownTeams[0];
        return (
          <div className="flex flex-col gap-2">
            {ownTeams.length > 1 && (
              <TeamSelectorPills
                teams={ownTeams}
                activeId={activeSister ? undefined : activeResultsTeamIdResolved}
                onSelect={setActiveResultsTeamId}
              />
            )}
            {sisterTeams.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs">
                {activeSister ? (
                  <>
                    <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 font-semibold text-zinc-600">
                      <Eye className="h-3 w-3" />
                      Vous regardez {teamLabel(activeSister)} (consultation)
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveResultsTeamId(backTo.id)}
                      className="font-semibold text-navy underline-offset-2 hover:underline"
                    >
                      ← Revenir à {teamLabel(backTo)}
                    </button>
                  </>
                ) : (
                  sisterTeams.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveResultsTeamId(t.id)}
                      className="inline-flex items-center gap-1 font-semibold text-ubac-blue underline-offset-2 hover:text-navy hover:underline"
                    >
                      {/* En bleu (retour de Cindy du 18/11, "plus de visibilité"). */}
                      <Eye className="h-3.5 w-3.5" />
                      Voir aussi {teamLabel(t)}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Bureau : tous les matchs du week-end. Coach / Famille : "Venez
          encourager !", matchs à domicile de tout le club (retours de Cindy
          du 13/11). */}
      {!forcedView && (view === "month" || view === "list") &&
        (isBureau ? (
          <WeekendStrip matches={weekendMatches} onSelectDay={selectDayKey} />
        ) : (
          <WeekendStrip matches={weekendMatches} variant="club" />
        ))}


      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* Retour de Cindy du 2026-08-22 : l'action principale de l'écran
              passe avant la navigation de date (flèches + mois), pas
              après. */}
          {/* Retour de Cindy du 21/09 : rien à créer manuellement depuis
              "Matchs officiels" -- ces événements viennent de la synchro
              FFBB (onglet FFBB), pas d'une création à la main ici. */}

          {/* Espaces réduits sur téléphone (07/12) : à 360px de large, les mois
              longs (septembre, novembre, décembre) faisaient passer "+" et
              Liste / Mois à la ligne. */}
          {view === "month" && (
            <div className="flex items-center gap-1 sm:gap-2">
              <button
                onClick={() => step(-1)}
                aria-label="Précédent"
                disabled={monthLoading}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-navy text-white transition-colors hover:bg-navy-dark disabled:cursor-wait disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              {/* Bouton "Aujourd'hui" retiré (retour de Cindy du 10/09) :
                  redondant avec la case du jour déjà surlignée dans la
                  grille du mois. La fonction "revenir au mois courant"
                  (utile après avoir navigué ailleurs) est conservée en
                  fusionnant avec la navigation de mois -- le libellé du
                  mois lui-même redevient cliquable. Retour de Cindy du 09/11 :
                  replacé ENTRE les deux flèches (au lieu d'après les
                  deux) -- "‹ Novembre 2026 ›", pas "‹ › Novembre 2026". */}
              <button
                type="button"
                onClick={goToday}
                disabled={monthLoading}
                title="Revenir au mois en cours"
                className="whitespace-nowrap rounded-full px-1 py-0.5 text-sm font-semibold capitalize text-zinc-900 transition-colors hover:bg-zinc-100 disabled:cursor-wait sm:px-1.5"
              >
                {headerLabel}
              </button>
              <button
                onClick={() => step(1)}
                aria-label="Suivant"
                disabled={monthLoading}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-navy text-white transition-colors hover:bg-navy-dark disabled:cursor-wait disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Retour de Cindy du 09/11 : ce même sélecteur vit maintenant
              dans l'encart jaune juste au-dessus (voir plus haut) pour
              Coach/Famille -- ne reste ici QUE pour le Bureau, qui garde
              son dropdown "toutes les équipes du club" à son emplacement
              habituel (jamais déplacé dans l'encart, voir isBureau). */}

          {/* Retour de Cindy du 12/09 ("Matchs officiels du club") :
              "pour venir encourager les autres équipes du club" -- ne
              touche jamais le filtre équipe/type ci-dessous (matchesTeamFilter
              ne s'applique volontairement pas à ces matchs-là, voir
              visibleEvents), pur ajout en lecture seule. Réservé à qui n'a
              pas déjà tout le club sous les yeux (!isBureau : Coach,
              Famille -- jamais Bureau, dont le calendrier couvre déjà
              toutes les équipes du club par construction, voir isBureau
              plus haut). Masqué sur les pages dédiées (forcedView, ex.
              "Matchs officiels"/"Résultats") : elles ont déjà leur propre
              sélecteur d'équipes plus bas, pas la peine de le doubler ici.
              Style résolument différent des autres pills de cette ligne
              (doré plutôt que navy/blanc/zinc) : jamais confondu avec
              "Filtrer par type", qui ne parle que de SES propres
              événements. Retour de Cindy du 12/09 (deuxième demande) :
              placé À GAUCHE de "Filtrer par type" (juste après le filtre
              équipe), pas après -- sur tous les espaces concernés. */}

          {/* Remplace "Masquer les entraînements" (retour de Cindy du
              10/09) : filtre par type d'événement plutôt qu'un seul
              interrupteur entraînements/reste -- visible sur le Calendrier
              et sur "Événements" (là où les entraînements peuvent
              apparaître), masqué sur les vues Matchs/Résultats où ils
              n'apparaissent de toute façon jamais (même condition
              qu'avant). Retour de Cindy du 12/09 : placé juste après le
              filtre par équipe -- puis juste après "Matchs officiels du
              club" (deuxième retour du 12/09, ce dernier passe devant) --
              vérifié sur les 3 espaces (Bureau/Coach/Famille), un seul
              composant partagé ici. "Domicile seulement" retiré le 04/11
              (retour de Cindy, "doublon") : le découpage "Match officiel
              (domicile)"/"(extérieur)" dans ce même menu couvre désormais
              ce besoin. */}
          {/* Retour de Cindy du 20/11 ("on ne crée pas des événements tous
              les jours") : plus de grande ligne jaune en haut du
              calendrier, un petit bouton à côté de Liste / Mois (rond "+"
              sur téléphone). Toujours absent de "Matchs officiels", qui
              viennent de la synchro FFBB. */}
          {canManage && view !== "officialMatches" && (
            <button
              type="button"
              onClick={() => {
                setEditingEvent(null);
                setCreateOpen((v) => !v);
              }}
              title="Créer un événement"
              aria-label="Créer un événement"
              className="flex h-8 items-center gap-1 rounded-full bg-ubac-yellow px-2 text-xs font-semibold text-navy shadow-sm transition-colors hover:bg-ubac-yellow-dark sm:px-3"
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Créer</span>
            </button>
          )}
          {forcedView === "clubEvents" && (
            <EventTypeFilterDropdown
              hiddenTypes={hiddenEventTypes}
              onChange={updateHiddenEventTypes}
            />
          )}

          {/* Tout à droite : c'est un réglage d'affichage, pas une action
              sur les données — il vient après ce qu'on fait, pas avant.
              Masqué sur les pages dédiées "Événements" / "Matchs
              officiels" / "Résultats" (forcedView) : basculer vers Mois
              n'y aurait pas de sens, l'onglet Calendrier existe déjà pour
              ça. */}
          {!forcedView && (
            // bg-white (retour de Cindy du 2026-08-25, "le bouton liste doit
            // etre blanc on ne le voit pas") : sans fond propre, ce groupe
            // laissait transparaître le fond pâle de la page — seul "Mois"
            // (actif, fond bleu marine) ressortait, "Liste" (texte gris pâle
            // sans fond) devenait quasi invisible sur un fond du même ton.
            <div className="flex items-center gap-0.5 rounded-full border border-zinc-200 bg-white p-0.5">
              <button
                onClick={() => setView("list")}
                title="Liste"
                className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition-colors sm:px-3 ${
                  view === "list" ? "bg-navy text-white" : "text-zinc-500 hover:bg-zinc-50"
                }`}
              >
                <List className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Liste</span>
              </button>
              <button
                onClick={() => setView("month")}
                title="Mois"
                className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition-colors sm:px-3 ${
                  view === "month" ? "bg-navy text-white" : "text-zinc-500 hover:bg-zinc-50"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Mois</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Bureau (retour de Cindy du 18/11, "de beaux espaces aérés et
          logiques") : même disposition que Coach / Famille -- le mois et
          Liste/Mois sur une ligne, puis le choix d'équipes et le filtre par
          type sur la ligne suivante. */}
      {!forcedView && isBureau && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {resultsTeams && resultsTeams.length > 1 ? (
            <TeamFilterDropdown
              teams={sortedResultsTeams}
              selectedIds={selectedResultTeamIds}
              onChange={setSelectedResultTeamIds}
              compact
            />
          ) : (
            <span />
          )}
          <EventTypeFilterDropdown hiddenTypes={hiddenEventTypes} onChange={updateHiddenEventTypes} />
        </div>
      )}

      {/* Coach / Famille (retour de Cindy du 18/11, "matchs officiels de tout
          le club pas assez visible, texte trop long, filtre mal placé") :
          un choix bien visible "Mes équipes | Tout le club" (Tout le club =
          ajoute les matchs officiels des autres équipes, en consultation),
          et le filtre par type d'événement à droite sur la même ligne. */}
      {!forcedView && !isBureau && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-0.5 rounded-full border border-zinc-200 bg-white p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                if (showClubMatches) void toggleClubMatches();
              }}
              aria-pressed={!showClubMatches}
              className={`flex items-center gap-1 rounded-full px-2.5 py-1.5 transition-colors ${
                !showClubMatches ? "bg-navy text-white" : "text-zinc-500 hover:bg-zinc-50"
              }`}
            >
              <Users className="h-3.5 w-3.5 shrink-0" />
              Mes équipes
            </button>
            <button
              type="button"
              onClick={() => {
                if (!showClubMatches) void toggleClubMatches();
              }}
              disabled={loadingClubMatches}
              aria-pressed={showClubMatches}
              title="Ajoute les matchs officiels des autres équipes du club (consultation)"
              className={`flex items-center gap-1 rounded-full px-2.5 py-1.5 transition-colors disabled:opacity-60 ${
                showClubMatches ? "bg-ubac-yellow text-navy" : "text-zinc-500 hover:bg-zinc-50"
              }`}
            >
              <Trophy className="h-3.5 w-3.5 shrink-0" />
              {loadingClubMatches ? "Chargement…" : "Tout le club"}
            </button>
          </div>
          <EventTypeFilterDropdown hiddenTypes={hiddenEventTypes} onChange={updateHiddenEventTypes} />
        </div>
      )}

      {/* Retour de Cindy du 09/11 ("redondant, on a déjà le bouton au clic
          qui nous indique l'équipe") : cette ligne "Événements de X, Y, Z
          (coachée/jouée)" vivait ici, juste sous la barre d'outils -- les
          pastilles de filtre par équipe juste au-dessus disent déjà la même
          chose. Supprimée (scopeTeams/scopeTeamRoleById retirés de ce
          composant en même temps, plus aucun autre usage -- voir
          coach-view.tsx, seul appelant à les avoir jamais transmis). */}

      {createTeams && createTeams.length > 0 && (
        <CreateEventForm
          // Remonte le formulaire à chaque changement d'événement édité (ou
          // au retour en mode création) : ses champs se préremplissent via
          // de simples initialiseurs d'état plutôt qu'un useEffect qui
          // ferait setState après coup (voir create-event-form.tsx).
          key={editingEvent?.id ?? "create"}
          teams={createTeams}
          existingNeeds={editingEvent ? (volunteerNeedsByEventId[editingEvent.id] ?? emptyVolunteerNeeds) : emptyVolunteerNeeds}
          allowClubWide={allowClubWide}
          open={createOpen || Boolean(editingEvent)}
          editingEvent={editingEvent}
          onClose={() => {
            setCreateOpen(false);
            setEditingEvent(null);
          }}
          onCreated={(created) =>
            setLocalEvents((prev) =>
              [...prev, ...created].sort(byStartTime)
            )
          }
          onUpdated={(updated) => {
            setLocalEvents((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
            setEditingEvent(null);
            // Retour de Cindy du 12/09 ("Répéter", "cette occurrence et les
            // suivantes") : propagation volontairement limitée aux champs
            // qui ne dépendent pas de la date -- jamais start_time/end_time/
            // impact_time, propres à chaque occurrence (voir le choix fait
            // dans le ConfirmDialog ci-dessus).
            if (editScope === "following" && updated.seriesId) {
              void propagateToFollowingOccurrences(updated);
            }
            setEditScope("one");
          }}
        />
      )}

      {view === "month" && monthLoad === "late" && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          Les entraînements de ce mois ne sont pas encore arrivés.
          <button
            type="button"
            onClick={() => navigateToMonth(viewMonth)}
            className="flex items-center gap-1 rounded-full bg-navy px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-navy-dark"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            Réessayer
          </button>
        </div>
      )}

      {view === "month" && (
      <div
        aria-busy={monthLoading}
        // -m-1 p-1 : overflow-hidden sert à l'animation de glissement, mais il
        // coupait le contour jaune d'aujourd'hui (3px hors de la case) un lundi
        // ou un dimanche (retour de Cindy du 07/12, sur téléphone).
        className="relative -m-1 overflow-hidden p-1"
        onTouchStart={onGridTouchStart}
        onTouchEnd={onGridTouchEnd}
      >
        {/* Posé PAR-DESSUS la grille, sans rien décaler : sinon un mois en
            cours de chargement ressemble à un mois sans entraînement. En haut
            de la grille, pas au centre : sur téléphone, le centre est souvent
            hors de l'écran au moment où l'on touche la flèche. */}
        {monthLoading && (
          <div className="absolute inset-0 z-10 flex items-start justify-center rounded-xl bg-white/60 pt-8 backdrop-blur-[2px] sm:pt-24">
            <div className="rounded-2xl border border-zinc-100 bg-white px-8 py-6 shadow-lg">
              <ClubLoader label={`Chargement ${/^[ao]/.test(headerLabel) ? "d'" : "de "}${headerLabel}...`} />
            </div>
          </div>
        )}
        <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {weekdayLabels.map((label) => (
            <div
              key={label}
              className="truncate px-0.5 text-center text-[10px] font-semibold uppercase tracking-wide text-zinc-400 sm:text-xs"
            >
              <span className="sm:hidden">{label.slice(0, 1)}</span>
              <span className="hidden sm:inline">{label}</span>
            </div>
          ))}
        </div>
        <div
          key={monthParamFor(viewMonth)}
          className={`mt-1 grid grid-cols-7 gap-1 sm:gap-1.5 ${
            slideDir > 0 ? "animate-ubac-slide-from-right" : slideDir < 0 ? "animate-ubac-slide-from-left" : ""
          }`}
        >
          {gridDays.map((d) => {
            const key = toKey(d);
            const dayEvents = eventsByDate.get(key) ?? [];
            const dayBirthdays = birthdaysByMonthDay.get(monthDayKey(d)) ?? [];
            const isCurrentMonth =
              d.getMonth() === viewMonth.getMonth() &&
              d.getFullYear() === viewMonth.getFullYear();
            const isToday = key === todayKey;
            const isSelected = key === selectedKey;
            const visible = dayEvents.slice(0, 3);
            const overflow = dayEvents.length - visible.length;
            // Retour de Cindy du 2026-08-25 : teinte les jours de vacances
            // scolaires (zone A) sur le grand calendrier — jamais sur le
            // bandeau "Cette semaine" de l'en-tête (voir week-strip-banner.tsx,
            // volontairement non touché). Un jour sélectionné garde sa
            // propre couleur, la sélection prime toujours sur la teinte.
            // orange-200/300 (retour de Cindy, "crème dans crème on y voit
            // rien") : orange-50/100, essayé d'abord, se fondait dans le
            // fond crème général de l'appli — teinte nettement plus soutenue
            // ici pour rester visible au premier coup d'œil.
            const holiday = schoolHolidayFor(d);
            // Calendrier "fun" (13/11) : jours passés plus pâles. Retour de
            // Cindy du 13/11 ("au lieu des points, un joli symbole... clair
            // pour tous les espaces") : un symbole par type d'événement, avec
            // un chiffre s'il y en a plusieurs (DaySymbols, day-symbols.tsx,
            // partagé avec l'espace Enfant) ; le résultat d'un match colore
            // son symbole (vert / rouge) ; gâteau d'anniversaire à part, en bas
            // à droite de la case.
            const isPast = key < todayKey;
            const symbolItems: DaySymbolItem[] = dayEvents.map((e) => ({
              eventType: e.event_type,
              cancelled: Boolean(e.cancelledAt) || isExemptMatch(e.event_type, e.title),
              result:
                showResultDots && e.teamScore !== null && e.opponentScore !== null
                  ? e.teamScore > e.opponentScore
                    ? "win"
                    : e.teamScore < e.opponentScore
                      ? "loss"
                      : "draw"
                  : null,
            }));

            return (
              <button
                key={key}
                onClick={() => setSelectedDate(d)}
                title={holiday ?? undefined}
                className={`relative flex min-h-[52px] w-full min-w-0 flex-col items-start gap-1 rounded-lg border p-1 text-left transition-colors sm:min-h-[104px] sm:rounded-xl sm:p-2 ${
                  isSelected
                    ? "border-navy bg-navy/5"
                    : holiday
                      ? "border-orange-300 bg-orange-200 hover:border-ubac-yellow/50"
                      : "border-zinc-100 bg-white hover:border-ubac-yellow/50"
                } ${!isCurrentMonth ? "opacity-40" : isPast && !isSelected ? "opacity-60" : ""} ${
                  isToday ? "ring-2 ring-ubac-yellow ring-offset-1" : ""
                }`}
              >
                {/* Rond du jour assez grand pour deux chiffres (retour de
                    Cindy du 13/11, "rond jaune pas centré au chiffre"). */}
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold leading-none tabular-nums sm:h-6 sm:w-6 sm:text-xs ${
                    isToday ? "bg-ubac-yellow text-navy" : "text-zinc-700"
                  }`}
                >
                  {d.getDate()}
                </span>
                <div className="flex w-full min-w-0 flex-col gap-0.5">
                  <div className="sm:hidden">
                    <DaySymbols items={symbolItems} />
                  </div>
                  <div className="hidden sm:flex sm:flex-col sm:gap-0.5">
                    {visible.map((e) => {
                      const { Icon } = symbolFor(e.event_type);
                      if (isExemptMatch(e.event_type, e.title)) {
                        return (
                          <span
                            key={e.id}
                            title={`${e.teamName} · exempt, pas de match`}
                            className="flex w-full min-w-0 items-center justify-start gap-0.5 whitespace-nowrap rounded bg-zinc-100 px-1 py-0.5 text-left text-[10px] font-semibold leading-none text-zinc-500"
                          >
                            <span className="min-w-0 truncate">Exempt</span>
                          </span>
                        );
                      }
                      return (
                        <span
                          key={e.id}
                          title={
                            e.cancelledAt
                              ? `Annulé${e.cancelledReason ? ` — ${e.cancelledReason}` : ""}`
                              : needsOrganizing(e)
                                ? `${pillLabel(e)} · besoin d'organisation non pourvu`
                                : (pillLabel(e) ?? undefined)
                          }
                          className={`flex w-full min-w-0 items-center justify-start gap-0.5 whitespace-nowrap rounded px-1 py-0.5 text-left text-[10px] font-semibold leading-none ${styleFor(e.event_type).pill} ${
                            e.cancelledAt ? "line-through opacity-60" : ""
                          }`}
                        >
                          {e.cancelledAt ? (
                            <Ban className="h-2.5 w-2.5 shrink-0 text-status-urgent-dark" />
                          ) : needsOrganizing(e) ? (
                            <AlertTriangle className="h-2.5 w-2.5 shrink-0 text-amber-600" />
                          ) : (
                            <Icon className="h-2.5 w-2.5 shrink-0" />
                          )}
                          <span className="min-w-0 truncate">{pillLabel(e)}</span>
                        </span>
                      );
                    })}
                    {overflow > 0 && (
                      <span className="text-[10px] font-semibold text-zinc-400">+{overflow}</span>
                    )}
                  </div>
                </div>
                {/* Anniversaires : à part, en haut à droite (retour de Cindy du
                    13/11), pour tous les espaces -- Bureau compris. Gâteau
                    seul sur téléphone, gâteau + prénom sur grand écran. */}
                <span className="sm:hidden">
                  <BirthdayCorner count={dayBirthdays.length} />
                </span>
                {dayBirthdays.length > 0 && (
                  <span className="absolute right-2 top-3 hidden max-w-[55%] items-center gap-0.5 truncate whitespace-nowrap rounded bg-pink-100 px-1 py-0.5 text-[10px] font-semibold leading-none text-pink-700 sm:inline-flex">
                    <Cake className="h-2.5 w-2.5 shrink-0" />
                    {dayBirthdays.length === 1
                      ? formatFirstName(dayBirthdays[0].firstName)
                      : "Anniversaires"}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      )}

      {view === "list" && (
        // gap-4 (retour de Cindy du 2026-08-25, "pas assez de marges entre
        // elles") : gap-2 laissait à peine 8px entre deux cartes, alors
        // que le fanion "Spécial" d'un tournoi déborde de -10px au-dessus
        // de sa propre carte (absolute -top-2.5) — la carte suivante s'en
        // trouvait quasiment collée dessus.
        <div className="flex flex-col gap-4">
          {upcomingListItems.length === 0 ? (
            <p className="text-sm text-zinc-500">Aucun événement à venir.</p>
          ) : (
            upcomingListItems.map((item) => (
              <div
                key={item.kind === "event" ? item.event.id : `bday-${item.member.id}`}
                className="flex flex-col gap-1"
              >
                <p className="text-xs font-semibold uppercase tracking-wide text-zinc-900">
                  {toKey(item.date) === todayKey
                    ? "Aujourd'hui"
                    : item.date.toLocaleDateString("fr-FR", {
                        weekday: "long",
                        day: "numeric",
                        month: "long",
                      })}
                </p>
                {item.kind === "event" ? renderEventCard(item.event) : renderBirthdayCard(item.member)}
              </div>
            ))
          )}
        </div>
      )}

      {(view === "results" ||
        view === "officialMatches" ||
        view === "clubEvents") && (
        <div className="flex flex-col gap-3">
          {/* Même sélecteur que "Mes Équipes" (team-selector-pills.tsx), ou
              la version "case à cocher" façon team-manager.tsx (Bureau) —
              voir resultsTeamSelector. Indispensable dès qu'on encadre ou
              joue dans plusieurs équipes, sans quoi les événements de
              toutes se mélangeaient dans un seul fil illisible. */}
          {resultsTeamSelector === "dropdown" ? (
            sortedResultsTeams.length > 1 && (
              <TeamFilterDropdown
                teams={sortedResultsTeams}
                selectedIds={selectedResultTeamIds}
                onChange={setSelectedResultTeamIds}
              />
            )
          ) : (
            <TeamSelectorPills
              teams={sortedResultsTeams}
              activeId={activeResultsTeamIdResolved}
              onSelect={setActiveResultsTeamId}
            />
          )}
          {/* Classement officiel FFBB, propre à une équipe précise (chaque
              équipe joue dans sa propre poule) — n'a donc de sens qu'avec
              le sélecteur "une équipe active à la fois", jamais en mode
              case à cocher (plusieurs équipes en même temps) ni pour les
              vues qui ne sont pas centrées sur les matchs officiels.
              Retour de Cindy du 21/09 : chargé via /api/ffbb-ranking
              (voir ffbbRanking plus haut) — l'équipe elle-même et les
              quelques équipes autour d'elle dans sa poule, jamais la
              poule entière (limite du widget FFBB source, acceptée par
              Cindy : "je ne veux que l'équipe concernée"). */}
          {showRankingCard &&
            (() => {
              const activeTeam = sortedResultsTeams.find(
                (t) => t.id === activeResultsTeamIdResolved
              );
              const label = activeTeam ? ` — ${teamLabel(activeTeam)}` : "";
              const isCurrent = ffbbRanking.forKey === activeMemberTeamIdsKey;

              if (!isCurrent || ffbbRanking.status === "loading") {
                return (
                  <div className="flex items-center gap-2 rounded-2xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-3">
                    <ListOrdered className="h-4 w-4 shrink-0 animate-pulse text-navy" />
                    <p className="text-sm text-zinc-500">
                      <span className="font-semibold text-zinc-600">Classement{label}</span> :
                      chargement…
                    </p>
                  </div>
                );
              }

              // Aucune des vraies équipes représentées par cet onglet n'a de
              // classement FFBB (lien non configuré, ou -- cas normal pour
              // une équipe mère comme U13M/U18M/Séniors M -- pas de lien du
              // tout puisqu'elle ne joue jamais elle-même, voir commentaire
              // de ffbbRanking plus haut).
              if (ffbbRanking.results.length === 0) {
                return (
                  <div className="flex items-start gap-2 rounded-2xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-3">
                    <ListOrdered className="h-4 w-4 shrink-0 text-navy" />
                    <p className="text-sm text-zinc-500">
                      <span className="font-semibold text-zinc-600">Classement{label}</span> :
                      pas encore publié par la FFBB — apparaîtra ici automatiquement dès les
                      premiers résultats de la saison.
                    </p>
                  </div>
                );
              }

              // Retour de Cindy du 28/10 ("onglet Phase 1 / Phase 2"), affiné
              // le 29/10 ("l'onglet doit apparaître même sans classement
              // encore publié, comme pour les matchs") : l'onglet apparaît
              // dès qu'au moins une des équipes représentées a un lien
              // Phase 2 CONFIGURÉ (hasPhase2, posé par ffbb-sync.tsx) --
              // plus seulement si un classement existe déjà pour elle. Pour
              // les Séniors (une seule phase cette saison), rien ne change
              // à l'écran.
              const anyPhase2 = ffbbRanking.results.some((r) => r.hasPhase2);
              // Retour de Cindy du 29/10 (re-affiné le même jour, "que ça
              // ouvre la phase deux partout") : le DÉFAUT s'aligne sur
              // displayResultsPhase plus bas (Phase 2 dès qu'elle est
              // configurée, pas seulement quand un classement y existe déjà)
              // -- cohérent avec la carte Matchs juste en dessous plutôt que
              // de les faire s'ouvrir chacune sur une phase différente. Tant
              // qu'aucun classement Phase 2 n'est encore publié, le message
              // "pas encore publié" (showPhase2NotYetPublished plus bas) le
              // dit explicitement, au lieu de montrer la Phase 1 en silence.
              // Même garde-fou que displayResultsPhase plus bas : jamais
              // juste "rankingPhase ?? ...", sinon un choix "Phase 2" fait
              // sur une équipe qui l'a reste collé en silence après avoir
              // changé d'équipe pour une qui ne l'a pas.
              const displayPhase = anyPhase2 ? (rankingPhase ?? 2) : 1;
              const visibleResults = ffbbRanking.results
                .map((r) => ({
                  teamId: r.teamId,
                  entries: displayPhase === 2 ? r.entriesPhase2 : r.entries,
                }))
                .filter((r) => r.entries.length > 0);
              // Phase 2 configurée mais pas encore publiée par la FFBB
              // (cas normal juste après avoir renseigné le lien, voir
              // sync-ffbb-all.ts : "0 équipe au classement" tant que la
              // FFBB n'a rien publié) -- même message que la carte
              // Classement vide plus haut, plutôt que de n'afficher rien
              // du tout sous l'onglet actif.
              const showPhase2NotYetPublished = displayPhase === 2 && visibleResults.length === 0;

              return (
                <div className="flex flex-col gap-2">
                  {anyPhase2 && (
                    <PhaseToggle phase={displayPhase} onChange={setRankingPhase} />
                  )}
                  {showPhase2NotYetPublished ? (
                    <div className="flex items-start gap-2 rounded-2xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-3">
                      <ListOrdered className="h-4 w-4 shrink-0 text-navy" />
                      <p className="text-sm text-zinc-500">
                        <span className="font-semibold text-zinc-600">Classement{label}</span> :
                        pas encore publié par la FFBB pour cette phase — apparaîtra ici
                        automatiquement dès les premiers résultats.
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {visibleResults.map(({ teamId, entries }) => (
                        <FfbbRankingTable key={teamId} entries={entries} label={label} />
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          {/* Retour de Cindy du 28/10 ("onglet Phase 2 dans Résultats,
              garder la phase 1 visible") : n'apparaît que si cette
              équipe/vue a vraiment des matchs de phase 2 -- sinon rien ne
              change à l'écran (Séniors 1/2, ou une catégorie jeune pas
              encore passée en phase 2). Même style que le sélecteur
              Liste/Mois plus haut, pour rester cohérent visuellement. */}
          {anyResultsPhase2 && (
            <PhaseToggle phase={displayResultsPhase} onChange={setResultsPhase} />
          )}
          {phasedSeasonListEvents.length === 0 ? (
            <EmptyState
              icon={CalendarDays}
              message={
                (view === "results" &&
                  "Aucun match programmé pour le moment — le calendrier de la saison apparaîtra ici.") ||
                (view === "officialMatches" && "Aucun match officiel programmé pour le moment.") ||
                (view === "clubEvents" && "Aucun événement programmé pour le moment.") ||
                ""
              }
            />
          ) : view === "results" ? (
            // "results" (Famille/Enfant, "matchs officiels + amicaux, avec
            // score") : jamais retouché par la fusion du 29/10 ci-dessous,
            // toujours la carte allégée pour tout le monde -- comportement
            // volontaire et inchangé.
            // gap-4 (voir plus haut, vue "list") : même filet contre le
            // fanion "Spécial" qui déborde au-dessus de sa carte.
            <div className="flex flex-col gap-4">
              {phasedSeasonListEvents.map((event) => renderResultCard(event))}
            </div>
          ) : view === "officialMatches" ? (
            // Bug du 30/10 ("les présences ne s'affichent plus sur les
            // matchs officiels à venir") : la fusion du 29/10 ("Résultats"
            // retiré, regroupé sous "Matchs officiels") avait par erreur
            // fait passer TOUTE la vue "officialMatches" par renderResultCard
            // (sans présences/bouton, pensé pour un match déjà joué) --
            // alors que ce commentaire au-dessus de forcedView dit bien
            // "planning ET résultats réunis". Le choix doit se faire par
            // ÉVÉNEMENT (déjà joué ou non), pas par vue entière -- même
            // test (hasAlreadyStarted) que celui utilisé À L'INTÉRIEUR de
            // renderResultCard pour afficher "Ajouter le score" ou non.
            <div className="flex flex-col gap-4">
              {phasedSeasonListEvents.map((event) =>
                hasAlreadyStarted(event.start_time) ? renderResultCard(event) : renderEventCard(event)
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {phasedSeasonListEvents.map((event) => renderEventCard(event))}
            </div>
          )}
        </div>
      )}

      {view === "month" && (
      <div id="calendar-day-detail" className="flex scroll-mt-4 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-zinc-900">
            {selectedKey === todayKey
              ? "Aujourd'hui"
              : selectedDate.toLocaleDateString("fr-FR", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                })}
          </p>
        </div>

        {detailEvents.length === 0 && detailBirthdays.length === 0 && monthLoad !== "idle" ? (
          // Mois pas encore arrivé : surtout pas "Rien de prévu", on n'en sait
          // rien.
          <div
            className={`h-36 rounded-2xl border border-zinc-100 bg-white/60 ${monthLoading ? "animate-pulse" : ""}`}
          />
        ) : detailEvents.length === 0 && detailBirthdays.length === 0 ? (
          // Journée vide (retour de Cindy du 13/11) : un petit mot plutôt
          // qu'un "Aucun événement" sec.
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-zinc-200 bg-white/60 px-4 py-6 text-center">
            <span className="flex h-10 w-10 animate-ubac-float items-center justify-center rounded-full bg-ubac-yellow/20 text-ubac-yellow-dark">
              <Sun className="h-5 w-5" />
            </span>
            <p className="text-sm font-semibold text-zinc-800">
              {selectedKey === todayKey
                ? "Rien de prévu aujourd'hui"
                : selectedKey < todayKey
                  ? "Rien ce jour-là"
                  : selectedDate.getDay() === 0 || selectedDate.getDay() === 6
                    ? "Week-end tranquille"
                    : "Rien de prévu ce jour-là"}
            </p>
            <p className="text-xs text-zinc-500">
              {selectedKey === todayKey
                ? "Journée repos, profitez-en !"
                : selectedKey < todayKey
                  ? "Aucun entraînement ni match ce jour-là."
                  : "Pas d'entraînement ni de match."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {detailBirthdays.map((m) => renderBirthdayCard(m, selectedKey === todayKey && !isBureau))}
            {(() => {
              // "Aujourd'hui" en direct (retour de Cindy du 13/11) : une
              // ligne "Maintenant" s'intercale entre les événements passés
              // et à venir de la journée.
              const showNow = selectedKey === todayKey && nowMs !== null;
              const nowIndex = showNow
                ? (() => {
                    const i = detailEvents.findIndex((e) => new Date(e.start_time).getTime() > (nowMs as number));
                    return i < 0 ? detailEvents.length : i;
                  })()
                : -1;
              const nowLine = showNow ? (
                <div key="now-line" className="flex items-center gap-2" aria-label="Maintenant">
                  <span className="relative flex h-2.5 w-2.5 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75 motion-reduce:animate-none" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
                  </span>
                  <span className="h-px flex-1 bg-red-300" />
                  <span className="text-[11px] font-bold uppercase tracking-wide text-red-500">
                    Maintenant ·{" "}
                    {new Date(nowMs as number).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }).replace(":", "h")}
                  </span>
                </div>
              ) : null;
              const cards = detailEvents.map((event) => renderEventCard(event));
              if (nowIndex >= 0 && nowLine) cards.splice(nowIndex, 0, nowLine);
              return cards;
            })()}
          </div>
        )}
      </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteEventTarget)}
        title="Supprimer l'événement ?"
        message={
          <>
            <p>Êtes-vous sûr de vouloir supprimer définitivement cet événement ?</p>
            {/* Retour de Cindy du 12/09 ("Répéter") : ne s'affiche que si
                l'événement fait partie d'une série -- pour un événement isolé,
                seriesId est null et ce bloc entier n'apparaît pas. */}
            {deleteEventTarget?.seriesId && (
              <div className="mt-3 flex flex-col gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm text-zinc-700">
                <p className="font-semibold text-zinc-800">
                  Cet événement fait partie d&apos;une série répétée.
                </p>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="delete-series-scope"
                    checked={deleteSeriesScope === "one"}
                    onChange={() => setDeleteSeriesScope("one")}
                    className="h-4 w-4 border-zinc-300 text-red-600 focus:ring-red-500"
                  />
                  Cette occurrence uniquement
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="delete-series-scope"
                    checked={deleteSeriesScope === "following"}
                    onChange={() => setDeleteSeriesScope("following")}
                    className="h-4 w-4 border-zinc-300 text-red-600 focus:ring-red-500"
                  />
                  Cette occurrence et toutes les suivantes
                </label>
              </div>
            )}
            {deleteEventTarget?.collecteId && (
              <label className="mt-3 flex items-start gap-2 text-sm text-zinc-700">
                <input
                  type="checkbox"
                  checked={deleteCollecteToo}
                  onChange={(e) => setDeleteCollecteToo(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-zinc-300 text-red-600 focus:ring-red-500"
                />
                <span>
                  Cet événement a une collecte de suivi dans Cotisations → Événements
                  payants ({deleteEventTarget.paidParticipants.length} participant
                  {deleteEventTarget.paidParticipants.length > 1 ? "s" : ""}). Supprimer
                  aussi cette collecte et les paiements déjà enregistrés dessus ?
                </span>
              </label>
            )}
          </>
        }
        confirmLabel="Supprimer"
        onConfirm={() =>
          deleteEventTarget &&
          confirmDeleteEvent(deleteEventTarget, deleteCollecteToo, deleteSeriesScope)
        }
        onCancel={() => setDeleteEventTarget(null)}
      />

      {/* Retour de Cindy du 30/10 ("un créneau annulé, comité des fêtes") :
          motif obligatoire -- `error` (ConfirmDialog) affiche "Le motif est
          obligatoire." sans fermer le dialogue tant que cancelReasonInput
          est vide (voir confirmCancelEvent). Une seule occurrence à la
          fois, volontairement -- pas de choix de portée série ici. */}
      <ConfirmDialog
        open={Boolean(cancelEventTarget)}
        title="Annuler l'événement ?"
        message={
          <div className="flex flex-col gap-2">
            <p>L&apos;événement reste visible, marqué &laquo;&nbsp;Annulé&nbsp;&raquo; avec le motif ci-dessous.</p>
            <label className="flex flex-col gap-1 text-sm text-zinc-700">
              Motif (obligatoire)
              <textarea
                value={cancelReasonInput}
                onChange={(e) => {
                  setCancelReasonInput(e.target.value);
                  if (cancelError) setCancelError(null);
                }}
                rows={2}
                placeholder="Ex. Comité des fêtes occupe la salle"
                className="rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
              />
            </label>
          </div>
        }
        confirmLabel="Annuler l'événement"
        error={cancelError}
        onConfirm={() => cancelEventTarget && confirmCancelEvent(cancelEventTarget)}
        onCancel={() => {
          setCancelEventTarget(null);
          setCancelError(null);
        }}
      />

      {/* Retour de Cindy du 12/09 ("Répéter") : demandé AVANT d'ouvrir
          CreateEventForm (jamais dedans) -- le formulaire d'édition reste
          identique pour tout le monde, seule la portée de l'enregistrement
          diffère (voir onUpdated de CreateEventForm ci-dessus). */}
      <ConfirmDialog
        open={Boolean(editSeriesChoiceTarget)}
        title="Modifier cet événement"
        destructive={false}
        message={
          <div className="flex flex-col gap-2">
            <p>Cet événement fait partie d&apos;une série répétée. Que souhaitez-vous modifier ?</p>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="edit-series-scope"
                checked={editScope === "one"}
                onChange={() => setEditScope("one")}
                className="h-4 w-4 border-zinc-300 text-navy focus:ring-navy"
              />
              Cette occurrence uniquement
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="edit-series-scope"
                checked={editScope === "following"}
                onChange={() => setEditScope("following")}
                className="h-4 w-4 border-zinc-300 text-navy focus:ring-navy"
              />
              Cette occurrence et toutes les suivantes
            </label>
            {editScope === "following" && (
              <p className="text-xs text-zinc-500">
                Seuls le titre, le type, le lieu, les notes et les équipes/commissions
                seront appliqués aux occurrences suivantes -- leurs horaires et heure
                d&apos;impact resteront ceux déjà enregistrés pour chaque date.
              </p>
            )}
          </div>
        }
        confirmLabel="Continuer"
        onConfirm={() => {
          if (editSeriesChoiceTarget) setEditingEvent(editSeriesChoiceTarget);
          setEditSeriesChoiceTarget(null);
        }}
        onCancel={() => setEditSeriesChoiceTarget(null)}
      />
    </div>
  );
}
