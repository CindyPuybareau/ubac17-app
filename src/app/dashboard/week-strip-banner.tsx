"use client";

import { useState } from "react";
import { AlarmClock, Ban, CalendarDays, Euro, ExternalLink, MapPin, Sparkles, StickyNote } from "lucide-react";
import {
  styleFor,
  isMatchType,
  isRedundantEventTitle,
  formatEventTime,
  formatImpactTime,
  showsImpactTime,
} from "@/app/dashboard/event-style";
import { RsvpAttendance } from "@/app/dashboard/calendar-view";
import { MatchSheetsLink } from "./match-sheets-context";
import { isExemptMatch, parseMatchTitle, resolveIsHome } from "@/lib/match-display";
import ExemptCard from "./exempt-card";
import RsvpControl from "./rsvp-control";
import MatchTasksPanel from "./match-tasks-panel";
import VolunteerNeedsPanel from "./volunteer-needs-panel";
import OrganisationCard from "./organisation-card";
import MatchOfficialsPanel from "./match-officials-panel";
import MatchVenue from "./match-venue";
import SalleBadge from "./salle-badge";
import ItineraryButton from "./itinerary-button";
import { venueQuery } from "./salles";
import { ACCOMPAGNEMENT_ROLE_CODE } from "./event-volunteer-needs";
import type { EventRoleType, EventTasksState, CarpoolOffer } from "./event-tasks";
import type { VolunteerNeed } from "./event-volunteer-needs";
import type { MatchOfficialAssignment } from "./match-official-roles";
import MatchCountdown from "./match-countdown";

// Bandeau "Cette semaine" intégré directement dans l'en-tête bleu marine
// (direction artistique validée par Cindy le 2026-08-24, sur maquette :
// "implanter dans le bandeau bleu ça fait joli"). Remplace l'ancienne
// carte crème séparée au-dessus du calendrier (family-week-banner.tsx,
// ajoutée le 2026-08-23 puis retirée le lendemain, "pas necessaire") —
// cette fois fondue dans l'en-tête existant plutôt qu'en doublon visuel.
//
// Semaine calendaire (lundi -> dimanche), pas une fenêtre glissante de 7
// jours à partir d'aujourd'hui : la frise reste la même toute la semaine,
// seul le jour surligné avance.
//
// "use client" nécessaire (retour de Cindy du 2026-08-24, après la
// première version en lecture seule) : un jour avec un point bien visible
// doit être cliquable et déplier la ou les cartes événement du jour juste
// en dessous, même habillage que le reste de l'app (voir EventRow,
// child-calendar-tab.tsx / renderEventCard, calendar-view.tsx).
const DAY_LETTERS = ["L", "M", "M", "J", "V", "S", "D"];

// Un enfant concerné par l'événement, avec sa réponse RSVP actuelle — le
// bandeau reçoit tout déjà calculé (page.tsx), il n'a plus qu'à afficher.
export type WeekStripRsvpPlayer = {
  id: string;
  name: string;
  status: string;
};

export type WeekStripEvent = {
  id: string;
  title: string | null;
  eventType: string | null;
  startTime: string;
  // Ajoutés le 14/09 (retour de Cindy, "les cartes du tableau de bord ne
  // ressemblent pas à celles du calendrier... pas de dates de fin non
  // plus") : DayEventCard n'affichait qu'un sous-ensemble des infos de
  // renderEventCard (calendar-view.tsx) faute de porter ces champs --
  // même parité que là-bas, sans le score ni les icônes de gestion
  // (modifier/supprimer/relancer), hors périmètre de cette carte-ci.
  endTime: string | null;
  impactTime: string | null;
  notes: string | null;
  // Retour de Cindy du 30/10 ("un créneau annulé") : null = actif.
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
  // notification (bell/push coachesOnly) sur l'équipe du match, même champ
  // que calendar-view.tsx (event.teamId).
  teamId: string | null;
  // Retour de Cindy du 2026-09-01 ("pouvoir dire présent ou absent et les
  // besoins en organisation, comme les autres cartes") : le bandeau
  // mélangeait jusqu'ici Coach + Famille en un seul tableau plat (perte de
  // l'origine à la fusion, voir dashboard/page.tsx) — source distingue
  // maintenant les deux, car les deux casquettes n'ont pas les mêmes droits
  // ici. Une famille répond présent/absent pour ses enfants ; un coach ne
  // répond jamais pour son propre match, il ne voit que les besoins
  // d'organisation (même règle que calendar-view.tsx). Quand la même
  // personne cumule les deux casquettes sur un même événement (elle est à
  // la fois coach de l'équipe et parent d'un joueur concerné), "family"
  // l'emporte (voir la fusion dans page.tsx) : elle garde son bouton
  // présent/absent pour son enfant.
  // "bureau" ajouté le 13/09 (carte "Prochain événement" du nouveau
  // Tableau de bord) : traité comme "coach" partout ci-dessous (jamais de
  // présent/absent, gestion complète des besoins) -- le Bureau n'a pas
  // plus de fiche joueur propre qu'un coach pour répondre à sa place.
  source: "coach" | "family" | "bureau";
  // Toujours vide pour un entraînement et côté coach — même règle que
  // calendar-view.tsx (un entraînement ne montre jamais l'onglet
  // Organisation, un coach ne répond jamais présent/absent).
  rsvpPlayers: WeekStripRsvpPlayer[];
  // Ajoutés le 14/09 (retour de Cindy, "je souhaiterais que les coachs
  // voient les présents ou absents... duplication de l'événement à venir
  // dans le tableau de bord") : même bloc "X présents/absents/en
  // retard/en attente" + "Qui sera là ?"/"Qui est absent ?" que
  // renderEventCard (calendar-view.tsx), visible sur TOUS les espaces qui
  // montrent cette carte (Bureau/Coach/Famille, pas seulement Famille --
  // hasRoster ci-dessous ne dépend jamais de `source`, même règle que
  // là-bas). Comptage sur l'effectif complet de l'événement (jamais
  // l'union multi-équipes réduite à un seul viewer) ; les listes
  // nominatives, elles, restent déjà réduites à ce que ce viewer a le
  // droit de voir (calculées en amont, jamais filtrées ici).
  rsvpCounts: { present: number; absent: number; late: number; pending: number };
  presentPlayers: { id: string; firstName: string | null; lastName: string | null }[];
  absentPlayers: { id: string; firstName: string | null; lastName: string | null }[];
  // Retour de Cindy du 18/09 ("voir aussi les joueurs en attente, partout
  // où c'est nécessaire") : même principe que presentPlayers/absentPlayers
  // ci-dessus, voir PendingPlayersList (calendar-view.tsx).
  pendingPlayers: { id: string; firstName: string | null; lastName: string | null }[];
  roles: EventRoleType[];
  tasks: EventTasksState;
  carpool: CarpoolOffer[];
  showCarpool: boolean;
  needs: VolunteerNeed[];
  // Retour du Bureau du 04/11 ("U9 Mixte, un seul coach") : seul cas où un
  // entraînement laisse quand même passer un besoin (Accompagnement, voir
  // isTrainingOpenToHelpers plus haut).
  openToClubHelpers: boolean;
  // "Organisation match à domicile" (retour de Cindy du 17/09) : même bloc
  // que calendar-view.tsx (MatchOfficialsPanel), gaté sur isMatchType +
  // isHome dans DayEventCard plus bas.
  matchOfficials: MatchOfficialAssignment[];
  // false UNIQUEMENT côté Espace Enfant (même frontière de sécurité que
  // needs=[]/paymentLink=null, voir enfant/view/page.tsx) : sans lui,
  // isHomeMatch resterait vrai sur un match à domicile de l'enfant et
  // afficherait un vrai panneau gérable (canManage=true côté source
  // "coach", réutilisé ici pour l'affichage lecture seule) à un enfant.
  matchOfficialsEnabled: boolean;
  // Retour de Cindy du 30/09 ("équipes sœurs") -- corrigé après coup
  // (audit du 30/09, "boutons de gestion actifs sur un match d'équipe
  // sœur") : un match "coach"/"bureau" dont la source est en fait un
  // événement lecture-seule (équipe sœur, readOnlyExternal côté
  // AdminUpcomingEvent, page.tsx) affichait quand même les vrais
  // panneaux gérables ci-dessous (canManage codé en dur à true), faute
  // de porter ce marqueur jusqu'ici -- même champ que calendar-view.tsx,
  // faux par défaut pour ne rien changer aux appelants existants.
  readOnlyExternal?: boolean;
};

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// Semaine calendaire (lundi -> dimanche) contenant aujourd'hui. Extraite ici
// (retour de Cindy du 09/11, cartes "Entraînement(s)/Match(s) de la
// semaine") pour que week-training-match-cards.tsx utilise exactement la
// même semaine que ce bandeau plutôt qu'un second calcul qui pourrait un
// jour diverger -- une seule vérité "cette semaine" dans toute l'appli.
export function getCurrentWeekRange(): { weekStart: Date; weekEnd: Date } {
  const today = startOfDay(new Date());
  const mondayOffset = (today.getDay() + 6) % 7; // lundi = 0 ... dimanche = 6
  const weekStart = new Date(today);
  weekStart.setDate(weekStart.getDate() - mondayOffset);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 7);
  return { weekStart, weekEnd };
}

function isSameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function weekSummary(events: WeekStripEvent[], weekStart: Date, weekEnd: Date): string {
  const inWeek = events.filter((e) => {
    const t = new Date(e.startTime);
    // Un exempt n'est pas un match de la semaine (07/12).
    return t >= weekStart && t < weekEnd && !isExemptMatch(e.eventType, e.title);
  });
  // Retour de Cindy du 07/09 ("Cette semaine / Rien de prévu cette
  // semaine. c'est redondant") : l'eyebrow "CETTE SEMAINE" juste
  // au-dessus (voir plus bas) porte déjà cette précision.
  if (inWeek.length === 0) return "Rien de prévu";

  let trainings = 0;
  let matches = 0;
  let others = 0;
  let soleMatch: WeekStripEvent | null = null;
  inWeek.forEach((e) => {
    if (e.eventType === "TRAINING") {
      trainings += 1;
    } else if (e.eventType === "MATCH" || e.eventType === "FRIENDLY" || e.eventType === "TOURNAMENT") {
      matches += 1;
      soleMatch = matches === 1 ? e : null;
    } else {
      others += 1;
    }
  });

  const parts: string[] = [];
  if (trainings > 0) parts.push(`${trainings} entraînement${trainings > 1 ? "s" : ""}`);
  if (matches > 0) parts.push(`${matches} match${matches > 1 ? "s" : ""}`);
  if (others > 0) {
    parts.push(`${others} autre${others > 1 ? "s" : ""} événement${others > 1 ? "s" : ""}`);
  }

  // Un seul match dans la semaine : on nomme directement son jour (et son
  // lieu si connu) dans la phrase — évite d'avoir à ouvrir le calendrier
  // pour une info aussi simple.
  let suffix = "";
  if (soleMatch) {
    const day = new Date((soleMatch as WeekStripEvent).startTime).toLocaleDateString("fr-FR", {
      weekday: "long",
    });
    const loc = (soleMatch as WeekStripEvent).location?.trim();
    // Retour de Cindy du 20/11 ("toujours le point dans le titre") : plus
    // de point au milieu de la phrase, le détail du match passe entre
    // parenthèses ("6 entraînements et 1 match (dimanche, à Saint Rogatien)").
    suffix = ` (${day}${loc ? `, à ${loc}` : ""})`;
  }

  // Retour de Cindy du 07/09 ("Cette semaine / Cette semaine : 4
  // entraînements... c'est redondant") : même correctif que la branche
  // "rien de prévu" juste au-dessus -- l'eyebrow "CETTE SEMAINE" porte déjà
  // cette précision, plus besoin de la répéter dans la phrase elle-même.
  const list =
    parts.length > 1 ? `${parts.slice(0, -1).join(", ")} et ${parts[parts.length - 1]}` : parts[0];
  return `${list}${suffix}`;
}

// Même habillage que EventRow (child-calendar-tab.tsx) et renderEventCard
// (calendar-view.tsx) : bordure pointillée + fanion "Spécial" pour un
// tournoi, bordure gauche épaisse pour un match officiel, fine sinon.
// Exportée le 13/09 (retour de Cindy, carte "Prochain événement" complète
// dans le nouveau Tableau de bord) : réutilisée telle quelle par
// space-dashboard-summary.tsx, jamais dupliquée.
export function DayEventCard({
  event,
  showDate = false,
}: {
  event: WeekStripEvent;
  // Retour de Cindy du 10/11 ("dans le tableau de bord on n'a pas les
  // dates des entraînements et matchs... on est un peu perdu") :
  // WeekTrainingMatchCards (plusieurs cartes de jours différents listées
  // à la suite, sans sélecteur de jour au-dessus) réutilise cette même
  // carte que WeekStripBanner -- où elle n'a jamais affiché le jour, son
  // propre sélecteur de jour juste au-dessus suffisait déjà à le dire.
  // Optionnel plutôt que systématique pour ne rien changer là où ce
  // contexte existe déjà (WeekStripBanner, jamais appelé avec ce prop).
  showDate?: boolean;
}) {
  if (isExemptMatch(event.eventType, event.title)) {
    return <ExemptCard teamName={event.teamName} startTime={event.startTime} />;
  }
  const style = styleFor(event.eventType);
  const parsed = parseMatchTitle(event.title);
  const home = resolveIsHome(event);
  const venue = venueQuery(event);
  const isTournament = event.eventType === "TOURNAMENT";
  const isOfficialMatch = event.eventType === "MATCH";
  // Retour de Cindy du 09/11 ("le trait à gauche des matchs officiels est
  // plus gros que celui des entraînements, faire pareil -- sur toutes les
  // cartes matchs officiels de l'appli") : border-l-8 ramené à border-l-4,
  // même épaisseur que le reste (entraînements, tournois...) -- plus aucune
  // carte de l'appli n'a de trait plus épais que les autres.
  const shellClass = isTournament
    ? "relative rounded-2xl border-2 border-dashed border-ubac-yellow bg-white p-3.5 shadow-sm"
    : isOfficialMatch
      ? `rounded-2xl border border-navy/15 bg-white p-3.5 shadow-sm border-l-4 ${style.border}`
      : `rounded-2xl border border-zinc-100 bg-white p-3.5 shadow-sm border-l-4 ${style.border}`;

  // Même règle que calendar-view.tsx : jamais d'onglet Organisation pour un
  // entraînement, même s'il porte un jour un rôle/besoin en base -- SAUF le
  // besoin Accompagnement sur un entraînement explicitement ouvert
  // (event.openToClubHelpers, retour du Bureau du 04/11), jamais
  // MatchTasksPanel dans ce cas.
  const isTraining = event.eventType === "TRAINING";
  const isTrainingOpenToHelpers = isTraining && event.openToClubHelpers;
  // Événement annulé (07/12) : plus rien à organiser, comme calendar-view.tsx.
  const hasTasks = !event.cancelledAt && !isTraining && (event.roles.length > 0 || event.showCarpool);
  const needs = isTrainingOpenToHelpers
    ? event.needs.filter((n) => n.roleCode === ACCOMPAGNEMENT_ROLE_CODE)
    : event.needs;
  const hasNeeds = !event.cancelledAt && (!isTraining || isTrainingOpenToHelpers) && needs.length > 0;
  // "Organisation match à domicile" (retour de Cindy du 17/09) : match
  // officiel/amical à domicile seulement, même règle que calendar-view.tsx
  // (isHomeMatch). `home` (resolveIsHome) retombe sur parseMatchTitle si
  // isHome n'est pas encore renseigné en base -- ce repli reste voulu ici
  // comme pour MatchVenue plus bas (ligne du lieu).
  const isHomeMatch =
    !event.cancelledAt && event.matchOfficialsEnabled && isMatchType(event.eventType) && home === true;
  // Même règle que renderEventCard (calendar-view.tsx) : indépendant de
  // `source` (Bureau/Coach/Famille voient tous ce bloc dès qu'un effectif
  // existe), pas réservé à la Famille comme le bouton Présent/Absent
  // individuel plus bas.
  const { present, absent, late, pending } = event.rsvpCounts;
  const hasRoster = present + absent + late + pending > 0;
  // Présent/Absent individuel (Famille) : sans objet sur un événement
  // annulé (audit visuel du 12/11).
  const isCancelled = Boolean(event.cancelledAt);

  return (
    <div className={shellClass}>
      {isTournament && (
        <span className="absolute -top-2.5 right-3 flex items-center gap-1 rounded-full bg-ubac-yellow px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-navy shadow-sm">
          <Sparkles className="h-3 w-3" />
          Spécial
        </span>
      )}
      {/* Retour de Cindy du 12/11 ("fais comme celle du calendrier : une
          seule ligne sur grand écran, une belle répartition sur petit
          écran, trop de blanc à droite sur tablette") : même disposition
          que renderEventCard (calendar-view.tsx) -- équipe, pastille,
          titre, date/heure, lieu + itinéraire dans UNE ligne qui se
          replie d'elle-même ; chaque groupe (date/heure, lieu +
          itinéraire) reste d'un seul tenant, jamais coupé au milieu. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex flex-wrap items-center gap-2">
          {event.teamName && (
            <span className="text-xs font-semibold uppercase tracking-wide text-ubac-blue">{event.teamName}</span>
          )}
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${style.badge}`}>
            {style.label}
          </span>
          {/* Même badge "Payant" que renderEventCard (calendar-view.tsx). */}
          {event.isPaid && (
            <span className="flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-800">
              <Euro className="h-3 w-3" />
              Payant
            </span>
          )}
          {/* Retour de Cindy du 30/10 ("un créneau annulé"). */}
          {event.cancelledAt && (
            <span className="flex items-center gap-1 rounded-full bg-status-urgent/10 px-2 py-0.5 text-[10px] font-bold uppercase text-status-urgent-dark">
              <Ban className="h-3 w-3" />
              Annulé
            </span>
          )}
          {/* Compte à rebours (retour de Cindy du 13/11, "un peu de fun"). */}
          {(isMatchType(event.eventType) || isTournament) && !event.cancelledAt && (
            <MatchCountdown startTime={event.startTime} endTime={event.endTime} />
          )}
        </span>
        {/* Retour de Cindy du 19/10 : Domicile/Extérieur vit sur le lieu
            (MatchVenue), pas dans le titre. Titre masqué quand il ne fait
            que répéter la pastille (12/11). */}
        {(isMatchType(event.eventType) || !isRedundantEventTitle(event.title, style.label)) && (
          <span className={`font-semibold text-zinc-900 ${event.cancelledAt ? "line-through text-zinc-400" : ""}`}>
            {isMatchType(event.eventType)
              ? (parsed.opponent ?? event.title ?? style.label)
              : (event.title ?? style.label)}
          </span>
        )}
        <span className="flex items-center gap-x-3 whitespace-nowrap text-sm text-zinc-500">
          <span className="flex items-center gap-1">
            {showDate && (
              <>
                <CalendarDays className="h-3.5 w-3.5 shrink-0 text-navy" />
                <span className="capitalize font-semibold text-zinc-700">
                  {new Date(event.startTime).toLocaleDateString("fr-FR", { weekday: "long" })}
                </span>
              </>
            )}
            {formatEventTime(event.startTime, event.endTime)}
          </span>
          {/* Heure d'arrivée en ambre (même distinction que renderEventCard). */}
          {event.impactTime && showsImpactTime(event.eventType) && (
            <span className="flex items-center gap-1 font-semibold text-amber-700">
              <AlarmClock className="h-3 w-3" />
              {formatImpactTime(event.impactTime)}
            </span>
          )}
        </span>
        {/* Lieu + itinéraire toujours ensemble (retour du 04/11). */}
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-500">
          {!isMatchType(event.eventType) && (event.location || event.salle) && (
            <>
              {event.location && (
                <span className="flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 shrink-0" />
                  {event.location}
                </span>
              )}
              {event.salle && <SalleBadge salle={event.salle} />}
            </>
          )}
          {isMatchType(event.eventType) && (
            <MatchVenue isHome={home} salle={event.salle} location={event.location} size="sm" />
          )}
          {venue && <ItineraryButton query={venue} />}
        </span>
        {/* Feuilles de match (12/11) : Bureau/Coach seulement. */}
        <MatchSheetsLink eventType={event.eventType} />
      </div>
      {event.cancelledAt && event.cancelledReason && (
        <p className="mt-1 text-xs italic text-zinc-500">Motif : {event.cancelledReason}</p>
      )}

      {event.notes && (
        <p className="mt-1 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
          <StickyNote className="h-3.5 w-3.5 shrink-0 translate-y-0.5" />
          {event.notes}
        </p>
      )}

      {event.isPaid && event.paymentLink && (
        <a
          href={event.paymentLink}
          target="_blank"
          rel="noreferrer"
          className="mt-1 flex w-fit items-center gap-1.5 rounded-full bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-600"
        >
          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
          Payer via HelloAsso
        </a>
      )}

      {/* Retour de Cindy du 14/09 ("je souhaiterais que les coachs voient
          les présents ou absents... duplication de l'événement à venir") :
          même bloc présences que renderEventCard (calendar-view.tsx), sur
          tous les espaces -- pastilles cliquables depuis l'audit visuel du
          12/11, et rien du tout sur un événement annulé. */}
      {hasRoster && !event.cancelledAt && (
        <div className="mt-2">
          <RsvpAttendance
            counts={event.rsvpCounts}
            presentPlayers={event.presentPlayers}
            absentPlayers={event.absentPlayers}
            pendingPlayers={event.pendingPlayers}
            eventId={event.id}
            canManage={(event.source === "coach" || event.source === "bureau") && !event.readOnlyExternal}
          />
        </div>
      )}

      {/* Présent/Absent : uniquement côté Famille, un enfant à la fois
          (même composant que family-attendance-requests.tsx). */}
      {event.source === "family" && !isCancelled && event.rsvpPlayers.length > 0 && (
        <div className="mt-2 flex flex-col gap-2">
          {event.rsvpPlayers.map((p) => (
            <RsvpControl
              key={p.id}
              eventId={event.id}
              playerId={p.id}
              playerName={event.rsvpPlayers.length > 1 ? p.name : undefined}
              currentStatus={p.status}
            />
          ))}
        </div>
      )}

      {/* Besoins d'organisation : même boîte rétractable "Organisation" que
          calendar-view.tsx, avec les mêmes règles de visibilité selon la
          casquette (voir WeekStripEvent.source). */}
      {event.source === "family" && (hasTasks || hasNeeds) && (
        <OrganisationCard>
          {hasTasks && (
            <MatchTasksPanel
              eventId={event.id}
              eventDate={event.startTime}
              roster={event.rsvpPlayers}
              myPlayerIds={event.rsvpPlayers.map((p) => p.id)}
              canAssignAnyone={false}
              initialTasks={event.tasks}
              initialCarpool={event.carpool}
              roles={event.roles}
              showCarpool={event.showCarpool}
              bare
            />
          )}
          {hasNeeds && (
            <VolunteerNeedsPanel
              eventId={event.id}
              needs={needs}
              myPlayerIds={event.rsvpPlayers.map((p) => p.id)}
              canManage={false}
              bare
            />
          )}
        </OrganisationCard>
      )}
      {event.source === "family" && isHomeMatch && (
        <OrganisationCard variant="terracotta">
          <MatchOfficialsPanel
            eventId={event.id}
            eventTitle={event.title}
            startTime={event.startTime}
            teamId={event.teamId}
            assignments={event.matchOfficials}
            canManage={false}
          />
        </OrganisationCard>
      )}
      {(event.source === "coach" || event.source === "bureau") && hasNeeds && (
        <OrganisationCard>
          <VolunteerNeedsPanel
            eventId={event.id}
            needs={needs}
            myPlayerIds={[]}
            canManage={!event.readOnlyExternal}
            canAddNeed={!isTrainingOpenToHelpers}
            bare
          />
        </OrganisationCard>
      )}
      {(event.source === "coach" || event.source === "bureau") && isHomeMatch && (
        <OrganisationCard variant="terracotta">
          <MatchOfficialsPanel
            eventId={event.id}
            eventTitle={event.title}
            startTime={event.startTime}
            teamId={event.teamId}
            assignments={event.matchOfficials}
            canManage={!event.readOnlyExternal}
          />
        </OrganisationCard>
      )}
    </div>
  );
}

// title (audit visuel du 12/11) : "Ma semaine" dans les espaces
// personnels (Coach, Famille, Enfant) ; "Cette semaine" par défaut, gardé
// pour le Bureau, qui voit tout le club.
export default function WeekStripBanner({
  events,
  title = "Cette semaine",
}: {
  events: WeekStripEvent[];
  title?: string;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const today = startOfDay(new Date());
  const { weekStart, weekEnd } = getCurrentWeekRange();

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + i);
    return d;
  });

  const summary = weekSummary(events, weekStart, weekEnd);
  const selectedDayEvents = selectedKey
    ? events
        .filter((e) => isSameDay(new Date(e.startTime), new Date(selectedKey)))
        .sort((a, b) => a.startTime.localeCompare(b.startTime))
    : [];

  return (
    // Retour de Cindy du 2026-08-25 ("mon espace parents deconne complet") :
    // pas de w-full ici — le conteneur parent (dashboard/page.tsx /
    // child-dashboard.tsx) place ce bandeau dans une colonne de grille avec
    // justify-self-center ; un enfant en w-full à l'intérieur entre en
    // conflit avec ce centrage (il essaie de remplir toute la largeur de
    // la colonne au lieu de se dimensionner à son propre contenu, plafonné
    // par max-w-2xl) et cassait l'alignement. mx-auto seul + max-w-2xl
    // suffit : la largeur se cale sur le contenu (texte + frise), centrée
    // par le parent.
    <div className="relative mx-auto flex max-w-2xl flex-col gap-2.5">
      {/* "sur pc tout à gauche ça ne va pas, le centrer" (retour précédent,
          toujours valable) : en sm:justify-between, la frise finissait
          collée au bord droit. Centré en groupe (texte + frise) au lieu
          d'étiré — mobile (colonne empilée, non concerné) inchangé. */}
      {/* Retour de Cindy du 2026-08-25 ("le texte en haut et le calendrier
          en bas... ce n'est pas bon c'est vilain") : sm:flex-wrap, ajouté
          au tour précédent contre le débordement horizontal, faisait
          justement passer la frise à la ligne sous le texte dès que la
          largeur disponible (contrainte par le wrapper absolute côté
          page.tsx/child-dashboard.tsx) était un peu juste — retiré.
          Le filet de sécurité anti-débordement reste : overflow-x-hidden
          sur le conteneur racine de la page (voir dashboard/page.tsx),
          qui rogne un éventuel dépassement au lieu de faire apparaître
          une barre de défilement, sans jamais casser la ligne texte+frise. */}
      {/* Retour de Cindy du 07/09 ("sur tablette, le texte n'est pas
          responsive") : côte à côte dès sm: (640px), la colonne de texte
          se retrouvait écrasée à quasi rien de large sur tablette --
          cette bannière vit dans un en-tête déjà partagé avec la photo/le
          prénom et les icônes (voir page.tsx, max-w-[calc(100%-18rem)]),
          donc la largeur réellement disponible ici est plus étroite que
          la largeur d'écran brute. Repoussé à lg: (1024px) : mobile ET
          tablette gardent la disposition empilée (texte sur toute la
          largeur, frise en dessous), qui ne force jamais un retour à la
          ligne caractère par caractère. */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-center lg:gap-8">
        {/* Retour de Cindy du 2026-08-24 ("même emplacement, plus gros") :
            même poids typographique que l'ancienne carte séparée
            (family-week-banner.tsx) — eyebrow "CETTE SEMAINE" + phrase en
            grand et gras, plutôt qu'une simple ligne discrète. */}
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-ubac-yellow">
            {title}
          </p>
          <p className="mt-0.5 text-lg font-bold text-white">{summary}</p>
        </div>
        {/* Retour de Cindy du 2026-08-24 ("non cliquable quand il n'y a pas
            d'évènement, on dirait un bug") : tous les jours sont
            cliquables, même sans point — un jour sans événement referme
            simplement le panneau (selectedDayEvents reste vide, aucune
            carte ne s'affiche) plutôt que d'avoir l'air cassé/désactivé. */}
        <div className="grid grid-cols-7 gap-1.5 lg:w-auto lg:shrink-0">
          {days.map((d) => {
            const isToday = isSameDay(d, today);
            // Retour de Cindy du 20/11 ("plusieurs événements dans un seul
            // point") : le nombre d'événements du jour quand il y en a
            // plusieurs, un simple point quand il n'y en a qu'un ; jours
            // déjà passés grisés.
            const dayCount = events.filter((e) => isSameDay(new Date(e.startTime), d)).length;
            const hasEvents = dayCount > 0;
            const isPast = !isToday && d < today;
            const key = d.toISOString();
            const isSelected = selectedKey === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedKey(isSelected ? null : key)}
                className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl px-1.5 py-1.5 text-center transition-colors hover:brightness-110 ${
                  isToday ? "bg-ubac-yellow text-navy-dark" : "bg-white/10 text-white/70"
                } ${isSelected ? "ring-2 ring-white" : ""} ${isPast ? "opacity-45" : ""}`}
              >
                <span className="text-[10px] font-semibold uppercase">
                  {DAY_LETTERS[(d.getDay() + 6) % 7]}
                </span>
                <span className="text-sm font-bold">{d.getDate()}</span>
                {/* Point bien visible (retour de Cindy) : couleur fixe
                    (pas par type d'événement) pour rester lisible quel que
                    soit le fond de la pastille (aujourd'hui en jaune, les
                    autres jours en blanc translucide). */}
                {dayCount > 1 ? (
                  <span
                    className={`flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-none tabular-nums ${
                      isToday ? "bg-navy-dark text-white" : "bg-ubac-yellow text-navy-dark"
                    }`}
                    aria-label={`${dayCount} événements`}
                  >
                    {dayCount}
                  </span>
                ) : (
                  <span
                    className={`my-1 h-1.5 w-1.5 rounded-full ${
                      hasEvents ? (isToday ? "bg-navy-dark" : "bg-ubac-yellow") : "bg-transparent"
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {selectedDayEvents.length > 0 && (
        // Retour de Cindy du 2026-08-25 ("centrer les symboles notif et
        // organigramme... ils devraient apparaitre au milieu") : ce panneau
        // est maintenant une superposition (absolute), pas un bloc en flux
        // normal — il ne fait donc plus jamais grandir la ligne de
        // l'en-tête quand il se déplie, ce qui permet de revenir à
        // sm:items-center sur la photo/les icônes (voir page.tsx /
        // child-dashboard.tsx) sans réintroduire le décalage qu'on
        // corrigeait avant ("laisser fixe le planning les symbole et la
        // photo").
        <div className="absolute inset-x-0 top-full z-20 mt-2 flex flex-col gap-4 rounded-2xl bg-white/95 p-3 shadow-lg sm:p-3.5">
          {selectedDayEvents.map((event) => (
            <DayEventCard key={event.id} event={event} />
          ))}
        </div>
      )}
    </div>
  );
}
