import { groupByFamily, type CompanionsFamilyLine } from "@/lib/event-companions";
import {
  mapAidRow,
  mapRefundRow,
  type CotisationAid,
  type CotisationRefund,
} from "@/lib/cotisation-followups";
import { redirect } from "next/navigation";
import { Mail } from "lucide-react";
import { createClient, getCurrentUser } from "@/lib/supabase/server";
import { chunkedQuery, runBatched, Semaphore } from "@/lib/batch";
import { logQueryErrors } from "@/lib/query-errors";
import { isExemptMatch } from "@/lib/match-display";
import { formatFirstName, formatLastName, formatPersonName } from "@/lib/names";
import { EMAIL_REPLY_TO } from "@/lib/email";
import { localDateFromParts } from "@/lib/local-date";
import { getSpaceDashboardSummary, type SpaceDashboardSummary } from "@/lib/space-dashboard";
import { getActiveFeaturedHighlights } from "@/lib/featured-highlights";
import {
  getCachedTeams,
  getCachedCategoryTariffs,
  getCachedAccessProfiles,
  getCachedOfficialsTrombinoscopePath,
} from "@/lib/reference-cache";
import {
  getSiblingTeamIds,
  getTrombinoscopeTeamId,
  isSharedRsvpTeamGroup,
  sortTeamsByGroup,
  widenTeamIdsForSharedRsvpGroups,
} from "@/lib/teams";
import DashboardTabs, { type DashboardTab } from "./dashboard-tabs";

// Retour de Cindy du 15/09 ("This page couldn't load" sur Vercel) : sans
// budget explicite, cette page tombait sur la limite de durée par défaut
// de Vercel -- bien avant que les requêtes en base (elles, patientes)
// n'aient fini de répondre, surtout pour un compte lourd comme Basile
// pendant un pic de charge partagée. Même correctif que /api/sync-ffbb
// (route.ts) : ne règle pas la lenteur elle-même, mais laisse la page le
// temps de répondre au lieu d'être tuée en cours de route par
// l'hébergeur.
// Relevé à 300s le 16/09 (retour de Cindy, nouvel échec "This page
// couldn't load" en prod) : 60s ne suffisait pas -- un cas réel mesuré en
// local (sans cette limite) a mis 107s à réussir, et Postgres lui-même
// tolère jusqu'à 2 minutes par requête (statement_timeout, réglage de la
// plateforme Supabase, vérifié directement en base). 300s est le plafond
// maximum du plan Hobby de Cindy avec Fluid Compute activé (vérifié dans
// Vercel -- Settings -- Functions -- Advanced Settings) ; au-delà, il
// faudrait un plan payant.
export const maxDuration = 300;
import AdminView from "./admin-view";
import type { RosterPlayer, TeamWithMembers } from "./team-manager";
import CoachView from "./coach-view";
import FamilyView from "./family-view";
import { type WeekStripEvent } from "./week-strip-banner";
import ClubHelperBanner, { type ClubHelperEvent } from "./club-helper-banner";
import type { FamilyTeamCardData } from "./family-team-card";
import type { BirthdaySource } from "./birthdays";
import type { AutomationKey } from "./automation-settings";
import {
  getNextEventForTeams,
  teamOrClubWideOrProfileFilter,
  unionRoster,
} from "./family-data";
import {
  getCarpoolOffersByEventId,
  getEventRoleTypesCached,
  getEventTasksByEventId,
  rolesForEventType,
  type EventTasksState,
} from "./event-tasks";
import {
  ACCOMPAGNEMENT_ROLE_CODE,
  getVolunteerNeedsByEventId,
  type VolunteerNeed,
} from "./event-volunteer-needs";
import { getMatchOfficialRolesByEventId, type MatchOfficialAssignment } from "./match-official-roles";
import { shouldOfferCarpool } from "./salles";
import {
  getSeasonVolunteerTallyByEventIds,
  type SeasonGuestVolunteer,
  type SeasonVolunteerTally,
} from "./season-bilan";
import { computeUnlinkedAccounts, type UnlinkedAccount } from "@/lib/unlinked-accounts";
import SelfLinkForm from "./self-link-form";
import { MatchSheetsProvider } from "./match-sheets-context";
import { TrainingsWindowProvider } from "./trainings-window-context";
import HighlightPopup from "./highlight-popup";
import { computeTrainingsWindow } from "@/lib/trainings-window";

// Retour de Cindy du 29/10 ("je veux du propre") : cette liste de colonnes
// était recopiée à la main dans 8 requêtes `.select(...)` events quasi
// identiques (Bureau, Coach, Famille, équipes sœurs...) -- une constante
// unique ici, pour qu'un futur ajout de colonne ne se fasse plus qu'à UN
// seul endroit (un oubli sur l'une des 8 copies faisait silencieusement
// diverger ce qu'un rôle voit par rapport à un autre, voir CLAUDE.md §3).
const EVENTS_SELECT_COLUMNS =
  "id, title, event_type, is_home, location, salle, away_venue_address, start_time, end_time, impact_time, ffbb_phase, series_id, notes, attendance_requested_at, cancelled_at, cancelled_reason, team_score, opponent_score, emarque_code, team_id, target_team_ids, target_profile_ids, target_profile_notes, restricted_audience, open_to_club_helpers, teams(id, name, category), collectes(id, prix, payment_link), ask_companions" as const;

type PlayerRow = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  category: string | null;
  profile_id: string | null;
  avatar_url: string | null;
  archived_at?: string | null;
};

type Person = { id: string; first_name: string | null; last_name: string | null };

export type AdminMemberTeam = {
  id: string;
  name: string | null;
  category: string | null;
};

export type AdminPenalite = {
  id: string;
  playerId: string;
  playerName: string;
  amount: number;
  notes: string | null;
  penaliteDate: string | null;
  statut: string | null;
  paidAt: string | null;
  // Retour de Cindy du 29/08 : lien HelloAsso pour payer cette pénalité
  // précise directement depuis son espace, saisi au cas par cas par le
  // Bureau (pas de collecte générique comme pour les cotisations).
  paymentLink: string | null;
};

// Retour de Cindy du 25/10 ("onglet Buvette dans Paiements... X € en CB,
// X € en espèces") : suivi financier indépendant, Bureau seul, jamais lié à
// un joueur (contrairement à AdminPenalite ci-dessus).
export type AdminBuvette = {
  id: string;
  buvetteDate: string | null;
  cardAmount: number;
  cashAmount: number;
  otherAmount: number;
  notes: string | null;
};

export type AdminSponsor = {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  renewalDate: string | null;
  notes: string | null;
  // Retour de Cindy du 29/08 : unifie ce suivi (jusqu'ici Bureau seul) avec
  // le tableau codé en dur qui alimentait la page d'accueil publique — logo/
  // lien affichés dans tous les espaces (voir SponsorDisplay plus bas), le
  // contrat reste strictement réservé au Bureau (jamais exposé via
  // sponsor_display).
  logoUrl: string | null;
  websiteUrl: string | null;
  contractType: string | null;
  sortOrder: number;
  // Retour de Cindy du 10/11 ("Exclu sponsor") : offre/remise membre déjà
  // proposée par le sponsor (ex. "10€ offerts dès 50€ d'achat"), purement
  // optionnelle -- exposée club entier via sponsor_display (voir
  // SponsorDisplay plus bas), contrairement au contrat/contact.
  offerText: string | null;
};

// Retour de Cindy du 10/11 ("Événements à la une") : liste COMPLÈTE
// (actives + expirées) pour l'écran de gestion Bureau -- distincte de
// FeaturedHighlight (lib/featured-highlights.ts), qui ne porte que les
// actives pour l'affichage carte/carrousel des 4 espaces.
export type AdminFeaturedHighlight = {
  id: string;
  title: string;
  imageUrl: string | null;
  linkUrl: string | null;
  eventId: string | null;
  eventTitle: string | null;
  endDate: string | null;
  sortOrder: number;
};

// Retour de Cindy du 16/10 ("Inventaire") : liste libre de matériel club,
// visible et modifiable par le Bureau ET les coachs (jamais rattaché à une
// équipe précise -- voir inventory_items).
export type AdminInventoryItem = {
  id: string;
  name: string;
  quantity: number;
};

// Vue publique (sponsor_display) : nom + logo + lien uniquement, jamais le
// contrat ni les coordonnées de contact — lisible par tous les espaces
// (Bureau/Coach/Famille) et par la page d'accueil publique non connectée.
// Jamais montré côté Enfant (retour de Cindy).
export type SponsorDisplay = {
  id: string;
  name: string;
  logoUrl: string;
  websiteUrl: string | null;
  // Retour de Cindy du 10/11 ("Exclu sponsor") : offre/remise membre,
  // purement optionnelle -- un sponsor sans offre reste affiché (nom +
  // logo), seule cette ligne ne s'affiche pas (voir exclu-sponsor-card.tsx).
  offerText: string | null;
  // Retour de Cindy du 11/11 ("on doit aussi avoir le telephone des
  // sponsors pour le joindre facilement") : SEUL contact_phone est exposé
  // club entier (jamais contact_name/contact_email, qui restent
  // Bureau-only -- voir AdminSponsor plus bas).
  contactPhone: string | null;
};

// Profils d'accès sur-mesure (retour de Cindy du 05/09, reprise du sujet
// mis en pause le 02/09) : un profil nommé + la liste des briques qu'il
// ouvre (voir la liste blanche de la migration 20261031130000). Assigné à
// un membre via club_administrators.access_profile_id -- NULL sur ce
// champ reste "Bureau complet", inchangé.
export type AdminAccessProfile = {
  id: string;
  name: string;
  briques: string[];
};

// Full registration record, mirroring the club's official enrollment form
// ("Suivi des Inscriptions"). Shared by the Bureau's editable member detail
// modal and the coach's read-only version.
export type MemberDetail = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  birthDate: string | null;
  category: string | null;
  sex: string | null;
  registrationEmail: string | null;
  registrationPhone: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  secondaryEmail: string | null;
  motherPhone: string | null;
  fatherPhone: string | null;
  otherPhones: string | null;
  secondaryAddress: string | null;
  licenseType: string | null;
  membershipType: string | null;
  fbiStatus: string | null;
  clubStatus: string | null;
  medicalNotes: string | null;
  otherNotes: string | null;
  imageRights: string | null;
  playerCharterAccepted: string | null;
  parentCharterAccepted: string | null;
  licenseNumber: string | null;
  // "Salarié" (retour de Cindy du 18/09) : repère indépendant du rôle
  // Bureau, ne donne aucun droit -- fait remonter la personne en tête des
  // sélecteurs "Personnes spécifiques"/"Choisir un membre" ailleurs.
  isSalarie: boolean;
  // Retour de Cindy du 30/09 ("brûlé") : porté par la ligne team_players de
  // l'équipe PRINCIPALE (teams[0]) -- verrouillé définitivement sur cette
  // équipe cette saison, ne pourra jamais être réaffecté vers son équipe
  // sœur (member-detail-modal.tsx, addableExtraTeams).
  isBurned: boolean;
  // Alertes d'expiration (voir /api/cron/expiry-alerts) : dates saisies à
  // la main par le Bureau, absentes de tout import existant — le club n'a
  // jamais suivi ces échéances de façon structurée jusqu'ici.
  licenseExpiresAt: string | null;
  medicalCertificateExpiresAt: string | null;
  teams: AdminMemberTeam[];
  // Un membre archivé (parti du club) ne doit plus apparaître dans les
  // widgets "à venir" (anniversaires...) — utilisé aussi bien côté Bureau
  // que Coach, d'où sa présence sur le type de base plutôt que sur
  // AdminMember seul (un coach voyait sinon les anniversaires de joueurs
  // partis, faute de ce champ sur sa propre vue).
  archivedAt: string | null;
  // Repli de contact (audit du 31/08) : un joueur invité par email (parent)
  // sans registration_email ni compte lié reste joignable via ce champ,
  // utilisé par team-card.tsx (contactsFor) — sur le type de base pour que
  // l'onglet Équipes (Bureau ET Coach) en bénéficie, pas seulement Membres.
  pendingParentEmail: string | null;
};

export type AdminMember = MemberDetail & {
  email: string | null;
  phone: string | null;
  hasParent: boolean;
  // pendingParentEmail: hérité de MemberDetail depuis le 31/08 (voir plus
  // haut) — plus dupliqué ici.
  // Teams this member also coaches, detected by matching their contact
  // email against a coach account's email — display-only (see the Membres
  // table's "Coach" badges), doesn't grant or reflect any actual access.
  coachTeams: AdminMemberTeam[];
  // This player's own login account, if any (players.profile_id) — lets the
  // Bureau manage that account's Coach/Bureau roles from the member modal.
  profileId: string | null;
  // This member's role in club_administrators (Bureau access), or null if
  // they have none. The specific label (Président, Trésorier...) is
  // stored in club_administrators.club_function; any non-null value
  // grants Bureau access today, ahead of finer-grained permissions.
  bureauRole: string | null;
  // Profil d'accès sur-mesure assigné à ce compte Bureau
  // (club_administrators.access_profile_id), ou null pour "Bureau complet"
  // (comportement inchangé) -- voir AdminAccessProfile.
  accessProfileId: string | null;
  // Teams this member's own player row is designated to coach before they
  // have a real account (team_pending_coaches) — display-only, mirrors
  // the free-text pending_coach_names shown on team cards.
  pendingCoachTeams: AdminMemberTeam[];
  // Dernière connexion réelle de CETTE fiche (son propre compte Supabase
  // Auth, jamais celui d'un parent) — null si elle n'a pas de compte lié
  // ou ne s'est jamais connectée. Alimenté par un trigger sur
  // auth.users.last_sign_in_at (voir la migration 20260817010000).
  lastLoginAt: string | null;
};

export type CollecteType = "STAGE" | "EVENEMENT" | "BOUTIQUE";

export type AdminCollecte = {
  id: string;
  name: string;
  type: CollecteType;
  prix: number | null;
  // Retour de Cindy du 2026-08-25 : un événement payant créé depuis "Créer
  // un événement" (create-event-form.tsx) rattache automatiquement sa
  // collecte à l'événement, avec un lien de paiement externe affiché sur sa
  // carte — voir aussi AdminUpcomingEvent.paymentLink plus bas.
  eventId: string | null;
  eventStartTime: string | null;
  // Retour de Cindy du 29/08 ("j'aimerai voir la date de l'evenement
  // payant, quand a til lieu ?") : instantané pris à la création de la
  // collecte (create-event-form.tsx), jamais effacé si l'événement est
  // ensuite supprimé (event_id -> null) ou "Événement payant" décoché —
  // contrairement à eventStartTime ci-dessus qui dépend d'une jointure en
  // direct vers events et redevient donc null dans ces deux cas.
  eventDate: string | null;
  paymentLink: string | null;
  // Retour de Cindy du 20/09 ("les membres... doivent apparaitre dans la
  // carte concerné seulement s'ils cliquent présent") : ids des joueurs
  // actuellement "présent" au RSVP de l'événement lié -- lecture seule,
  // dérivé de rsvpsByEvent (déjà chargé pour tout le tableau de bord, pas
  // de requête en plus). null pour une collecte sans événement (Stage,
  // Boutique) : pas de filtrage applicable dans ce cas.
  presentPlayerIds: string[] | null;
  // Retour de Cindy du 25/10 ("on ne fait pas le distingo si on regarde
  // tous les stages créés") : équipe de l'événement lié, pour afficher le
  // même badge coloré (categoryTheme, team-card.tsx) que partout ailleurs
  // dans l'appli -- null pour une collecte sans événement (Stage,
  // Boutique) ou dont l'événement ne cible aucune équipe précise.
  eventTeamCategory: string | null;
  // Retour du comptable du 25/10 ("stage de la Toussaint... pas de vision
  // consolidée") : étiquette de regroupement -- les collectes qui
  // partagent la même valeur non nulle apparaissent réunies dans un
  // "dossier" sur l'écran Événements payants (cotisations-manager.tsx).
  groupLabel: string | null;
};

// Default season price per team category (Bureau-editable, see
// category-tariffs-editor.tsx) — feeds the DB trigger that auto-creates a
// cotisation row when a member is created or assigned to a team.
export type AdminCategoryTariff = {
  category: string;
  prix: number;
};

export type CotisationPayment = {
  id: string;
  amount: number;
  mode: string;
  detail: string | null;
  expectedCashDate: string | null;
  paidAt: string;
};

// Comptes rendus (retour de Cindy du 2026-09-01) : mairies/Bureau/coachs,
// texte simple rédigé dans l'appli (voir club-reports-section.tsx) — RLS
// (migrations 20260901010000/20260901020000) filtre déjà tout seule ce que
// chaque rôle a le droit de VOIR, donc une seule requête suffit ici, jamais
// une par catégorie/par rôle. authorName résolu ici (pas dans le composant
// client) : les comptes rendus COACH sont visibles par tous les coachs
// (retour explicite de Cindy, "visible pour le bureau et les coach"), donc
// il faut pouvoir dire qui a écrit quoi.
export type ClubReport = {
  id: string;
  category: "MAIRIE" | "BUREAU" | "COACH" | "CD17_LIGUE";
  title: string;
  reportDate: string;
  body: string | null;
  createdBy: string | null;
  authorName: string | null;
  // CD17_LIGUE uniquement (20260901030000) : un vrai fichier déposé, jamais
  // du texte. fileUrl est une URL signée déjà prête à l'emploi, générée ici
  // (jamais côté client) — un lien <a href> classique au premier rendu,
  // pas une navigation déclenchée après un clic + un aller-retour réseau,
  // qui se ferait bloquer par le bloqueur de popup sur iPhone.
  filePath: string | null;
  fileUrl: string | null;
  updatedAt: string;
};

export type AdminCotisation = {
  id: string;
  saison: string;
  prix: number | null;
  remise: number | null;
  paiement: number | null;
  statut: string | null;
  mode_paiement: string | null;
  playerName: string;
  firstName: string | null;
  lastName: string | null;
  category: string | null;
  // Retour de Cindy du 25/09 ("les bénévoles doivent pouvoir... présent ou
  // absent... payer via HelloAsso") : une ligne peut désormais représenter
  // un bénévole invité sur un événement payant (jamais de fiche membre),
  // playerId devient alors null et isGuest vrai -- même convention que
  // SeasonGuestVolunteer/VolunteerTable (season-bilan-tables.tsx).
  playerId: string | null;
  isGuest: boolean;
  membershipType: string | null;
  fbiStatus: string | null;
  collecteId: string | null;
  collecteType: CollecteType | null;
  collecteName: string | null;
  payments: CotisationPayment[];
  // Retour de Cindy du 07/09 ("indicateur d'urgence... ancienneté de
  // l'impayé" sur la carte KPI Bureau) : date de création de la ligne,
  // seul signal d'ancienneté disponible (pas de date d'échéance propre à
  // une cotisation) -- voir la carte "Cotisations en attente" dans
  // bureau-dashboard.tsx.
  createdAt: string | null;
  // Retour de Cindy du 25/10 ("le comptable n'a pas trouvé comment ajouter
  // un participant... qui ne s'est pas noté présent") : vrai pour une ligne
  // créée via "Ajouter des participants" (cotisations-manager.tsx), jamais
  // par sync_paid_event_cotisation_on_rsvp (base de données) -- sert à la
  // garder visible même à 0 € sans RSVP "Présent" (visibleCollecteCotisations,
  // cotisations-manager.tsx), le trigger lui-même ne la supprime jamais.
  addedManually: boolean;
  // Liste "À vérifier" de la page Cotisations (retour de Cindy du 18/11) :
  // date à laquelle le Bureau a indiqué "C'est normal" -- null tant que
  // personne n'a regardé (cotisation-checks.tsx).
  verifieeLe?: string | null;
  // Suivis comptables (retour de Cindy du 18/11) : aides Pass Sport / ANCV
  // et remboursements -- chargés pour le Bureau seulement.
  aids?: CotisationAid[];
  refunds?: CotisationRefund[];
};

// Transforme une ligne brute de "cotisations" (avec ses jointures players/
// collectes) en AdminCotisation — utilisé aussi bien pour la vue Bureau que
// pour la carte "Ma cotisation" côté parent, qui lisent la même table avec
// la même forme de requête.
function mapCotisationRow(
  c: {
    id: string;
    saison: string;
    prix: number | null;
    remise: number | null;
    paiement: number | null;
    statut: string | null;
    mode_paiement: string | null;
    player_id: string | null;
    guest_name: string | null;
    collecte_id: string | null;
    created_at: string | null;
    added_manually: boolean;
    verifiee_le?: string | null;
    players: unknown;
    collectes: unknown;
  },
  paymentsByCotisationId: Map<string, CotisationPayment[]>,
  followUps?: { aids: Map<string, CotisationAid[]>; refunds: Map<string, CotisationRefund[]> }
): AdminCotisation {
  const player = c.players as unknown as {
    first_name: string | null;
    last_name: string | null;
    category: string | null;
    membership_type: string | null;
    fbi_status: string | null;
    team_players: { teams: { name: string | null; category: string | null } | null }[] | null;
  } | null;
  // Retour de Cindy du 2026-09-01 ("z.Sénior" affiché alors que Membres
  // montre "Loisirs F") : players.category est un texte figé, rempli une
  // fois à l'import et jamais mis à jour par tous les chemins qui changent
  // l'équipe d'un joueur ensuite (seule la fiche membre le fait). L'équipe
  // réellement affectée (team_players -> teams.category, la même donnée
  // que la colonne "Équipe(s)" de Membres depuis le 31/08) prime donc ici ;
  // players.category ne sert plus qu'en dernier recours, pour un joueur
  // qui n'a jamais été affecté à aucune équipe.
  const realCategory = player?.team_players?.[0]?.teams?.category ?? null;
  const collecte = c.collectes as unknown as {
    id: string;
    name: string;
    type: CollecteType;
  } | null;
  return {
    id: c.id,
    saison: c.saison,
    prix: c.prix,
    remise: c.remise,
    paiement: c.paiement,
    statut: c.statut,
    mode_paiement: c.mode_paiement,
    playerId: c.player_id,
    isGuest: c.player_id === null,
    createdAt: c.created_at,
    addedManually: c.added_manually,
    verifieeLe: c.verifiee_le ?? null,
    payments: paymentsByCotisationId.get(c.id) ?? [],
    aids: followUps?.aids.get(c.id) ?? [],
    refunds: followUps?.refunds.get(c.id) ?? [],
    membershipType: player?.membership_type ?? null,
    fbiStatus: player?.fbi_status ?? null,
    collecteId: c.collecte_id,
    collecteType: collecte?.type ?? null,
    collecteName: collecte?.name ?? null,
    // guest_name en repli (retour de Cindy du 25/09) : un bénévole invité
    // n'a pas de fiche players, juste le nom tapé au moment de répondre
    // présent (comme Greg Martin pour "Je me propose", event-volunteer-
    // needs.ts) -- jamais splitté en prénom/nom, contrairement à un membre.
    playerName: player
      ? formatPersonName(player.first_name, player.last_name, "Joueur")
      : (c.guest_name ?? "Invité·e"),
    firstName: player?.first_name ?? null,
    lastName: player?.last_name ?? null,
    category: realCategory ?? player?.category ?? null,
  };
}

export type AdminUpcomingEvent = {
  id: string;
  title: string | null;
  event_type: string | null;
  // true = domicile, false = extérieur, null = non précisé. Ne concerne
  // que les matchs (MATCH, FRIENDLY).
  isHome: boolean | null;
  // Date de la demande de présences faite par le coach, null si aucune.
  // Déclenche le bandeau "le coach attend ta réponse" côté famille.
  attendanceRequestedAt: string | null;
  // Retour de Cindy du 30/10 ("un créneau annulé, comité des fêtes") :
  // null = actif. Posé (avec son motif) depuis calendar-view.tsx, jamais
  // ailleurs -- l'événement reste visible et modifiable, juste marqué.
  cancelledAt: string | null;
  cancelledReason: string | null;
  // Score saisi par le coach après coup — null tant qu'il ne l'a pas
  // renseigné (jamais pour un entraînement). Deux colonnes distinctes
  // plutôt qu'un texte libre : is_home dit déjà domicile/extérieur, ces
  // deux-là disent qui a gagné.
  teamScore: number | null;
  opponentScore: number | null;
  // Retour du comptable de Cindy (30/10) : code e-Marque à noter pour
  // chaque match officiel (MATCH, jamais amical) à domicile -- renseigné
  // par le Bureau seul (match-emarque-code.tsx), jamais Coach/Famille/
  // Enfant (calendar-view.tsx, gaté sur allowClubWide comme le reste des
  // écrans Bureau-only).
  emarqueCode: string | null;
  location: string | null;
  salle: string | null;
  // Retour de Cindy du 07/11 ("les itinéraires ne sont pas bons") : adresse
  // réelle de la salle adverse pour un match extérieur, remontée par la
  // fiche détail FFBB (voir ffbb-sync.ts) -- null tant qu'elle n'a pas
  // encore été résolue, jamais "Extérieur" (voir salles.ts/venueQuery).
  awayVenueAddress: string | null;
  start_time: string;
  end_time: string | null;
  // Retour de Cindy du 12/09 ("heure d'impact") : heure à laquelle les
  // participants doivent être arrivés/prêts, avant start_time -- stockée
  // en absolu (jamais un delta), null si non renseignée. Affichée sur la
  // carte à la suite de l'heure de début, utilisée par le rappel J-1 des
  // matchs (api/cron/match-reminders) à la place de start_time quand
  // elle existe.
  impactTime: string | null;
  // Retour de Cindy du 28/10 ("onglet Phase 1 / Phase 2") : posée par la
  // synchro FFBB (scripts/sync-ffbb-all.ts) sur un match importé -- null
  // pour tout le reste (entraînement, réunion... et tout match déjà
  // enregistré avant ce chantier, qui veut dire "phase 1" tel quel, jamais
  // besoin de les retoucher). Sert uniquement à Matchs officiels/Résultats
  // (calendar-view.tsx) pour proposer le même onglet Phase 1/Phase 2 que
  // le classement, et seulement si une vraie phase 2 existe.
  ffbbPhase: number | null;
  // Retour de Cindy du 12/09 ("Répéter") : commun à toutes les occurrences
  // générées par une même création répétée -- null pour un événement
  // isolé (comportement historique). Sert uniquement à proposer "cette
  // occurrence uniquement" vs "cette occurrence et les suivantes" à la
  // modification/suppression (calendar-view.tsx) ; jamais une règle de
  // récurrence en soi, chaque occurrence reste une ligne indépendante.
  seriesId: string | null;
  notes: string | null;
  // Retour de Cindy du 2026-08-25 ("Créer un événement" -> "Événement
  // payant") : dérivé de la présence d'une collecte rattachée à cet
  // événement (collectes.event_id) — jamais stocké sur events lui-même, la
  // collecte reste la source de vérité pour le prix/suivi des paiements
  // (Cotisations -> Événements payants). paymentLink alimente le bouton
  // "Payer" affiché sur la carte ; null tant qu'il n'a pas été renseigné.
  isPaid: boolean;
  // Retour de Cindy du 2026-08-25 ("je ne peux pas modifier ce que je
  // veux") : id de la collecte + tarif, nécessaires pour préremplir et
  // mettre à jour "Événement payant" depuis le formulaire de modification
  // (voir create-event-form.tsx, editingEvent).
  collecteId: string | null;
  paidAmount: number | null;
  paymentLink: string | null;
  // Retour de Cindy du 2026-08-25 ("il faut que l'on comprenne le stage
  // concerné") : joueurs inscrits à la collecte rattachée, pour affichage
  // sur la carte (voir PaidParticipantsList, calendar-view.tsx) — jamais
  // rempli côté Enfant (pas de liste nominative de paiement dans cet
  // espace, même restriction que le reste).
  paidParticipants: { id: string; firstName: string | null; lastName: string | null }[];
  teamId: string | null;
  // Événement club réservé à quelques équipes (voir 20261012000000) —
  // null pour un événement à une seule équipe ou vraiment "Tous les
  // groupes". Sert à préremplir le sélecteur de portée en édition et à
  // afficher un badge "Équipes ciblées" au lieu de "Tous les groupes".
  targetTeamIds: string[] | null;
  // "Personnes spécifiques" (retour de Cindy du 18/09, cas Jean
  // BOUYER-POINOT/Jules DARNIS) : comptes ciblés directement, additif à
  // team_id/targetTeamIds (jamais un remplacement) -- voir create-event-
  // form.tsx, scopeMode "profiles" et le champ "+ Inclure aussi...".
  targetProfileIds: string[] | null;
  // Consigne pour les personnes ci-dessus (retour de Cindy du 18/09,
  // "pouvoir mettre une note sur ce que doit faire la personne
  // spécifique choisie", ex. "préparer la salle") -- distincte de `notes`
  // (générale, visible par tout le monde) ; sans effet si
  // targetProfileIds est vide.
  targetProfileNotes: { id: string; name: string; note: string }[] | null;
  // Retour de Cindy du 16/09 ("Bureau seul" / "Coachs seuls") : ne
  // s'applique qu'à une Réunion sans équipe (team_id et targetTeamIds
  // tous deux null) -- "BUREAU" ou "COACHS", distingue les deux variantes
  // qui partagent sinon exactement la même forme. Null pour tout le
  // reste (réunion d'équipe, ou tout autre type d'événement).
  restrictedAudience: "BUREAU" | "COACHS" | null;
  // Retour du Bureau du 04/11 ("U9 Mixte, un seul coach") : seulement vrai
  // pour un entraînement explicitement ouvert, voir calendar-view.tsx/
  // club-helper-banner.tsx.
  openToClubHelpers: boolean;
  // "Combien de personnes accompagnent ?" (retour de Cindy du 19/11) :
  // seulement sur un Événement club dont le Bureau a coché la case.
  askCompanions?: boolean;
  // Nombre déclaré par licencié présent (> 0 seulement) -- pour le
  // compteur de la famille sur la carte de l'événement.
  companionsByPlayerId?: Record<string, number>;
  // Espace Famille : les licenciés de CE compte (ses enfants, lui-même)
  // concernés par l'événement -- le compteur est celui de la famille, même
  // quand l'écran n'affiche qu'un enfant à la fois (onglets enfants).
  companionsFamilyIds?: string[];
  // Bureau seulement : total des accompagnants, compté une fois par
  // famille (src/lib/event-companions.ts).
  companionsTotal?: number;
  // Bureau seulement : une ligne par famille présente (détail + export
  // Excel pour le comptable, retour de Cindy du 19/11).
  companionsFamilies?: CompanionsFamilyLine[];
  teamName: string;
  rsvpCounts: {
    present: number;
    absent: number;
    late: number;
    pending: number;
  };
  // Coéquipiers ayant répondu Présent, avec leur nom — pour le module "Qui
  // sera là ?" de la carte d'événement. Retour de Cindy du 30/08 : visible
  // sur les 3 espaces (Bureau/Coach/Famille, voir buildPresentPlayers) —
  // avant cette date, seul le bloc Famille le renseignait.
  presentPlayers?: {
    id: string;
    firstName: string | null;
    lastName: string | null;
  }[];
  // Retour de Cindy du 11/09 ("qui est absent ?") : même principe que
  // presentPlayers ci-dessus, voir buildAbsentPlayers -- pour Coach/
  // Famille, le roster passé à buildAbsentPlayers est déjà réduit aux
  // équipes que ce viewer a le droit de voir (jamais l'union complète
  // d'un événement multi-équipes), contrairement à rsvpCounts qui, lui,
  // reste sur l'effectif complet de l'événement (comptage seulement,
  // aucune identité exposée).
  absentPlayers?: {
    id: string;
    firstName: string | null;
    lastName: string | null;
  }[];
  // Retour de Cindy du 18/09 ("voir aussi les joueurs en attente, partout
  // où c'est nécessaire") : même principe que presentPlayers/absentPlayers
  // ci-dessus, voir buildPendingPlayers -- qui n'a encore aucun statut
  // enregistré pour cet événement.
  pendingPlayers?: {
    id: string;
    firstName: string | null;
    lastName: string | null;
  }[];
  // Retour de Cindy du 12/09 ("Matchs officiels du club") : jamais construit
  // ici (page.tsx) -- injecté uniquement côté client (calendar-view.tsx,
  // toggle "Matchs officiels du club") pour un match d'une AUTRE équipe,
  // affiché en pure consultation. Masque la boîte Organisation sur ce genre
  // de carte (voir renderEventCard) : les icônes modifier/supprimer et
  // "Ajouter le score" sont déjà masquées par canManageEvent (toujours faux
  // pour ce genre d'événement de toute façon, voir canManageThisEvent).
  readOnlyExternal?: boolean;
  // Retour de Cindy du 30/09 ("les besoins d'organisation... un Séniors M1
  // doit pouvoir se proposer à l'e-marque ou la buvette de Séniors M2")
  // : distinct de readOnlyExternal -- celui-ci reste vrai (présent/absent
  // bloqué), mais ce match-ci autorise quand même le "je me propose" sur
  // les besoins classiques/officiels (calendar-view.tsx, renderEventCard).
  // Vrai UNIQUEMENT pour une paire sœur (siblingTeamIdSet plus bas) --
  // jamais pour le toggle "Matchs officiels du club" (calendar-view.tsx,
  // readOnlyExternal:true côté purement client, ne porte jamais ce champ),
  // pour ne pas ouvrir le bénévolat à n'importe quel match du club parcouru
  // via ce bouton.
  volunteeringOpen?: boolean;
  // Retour de Cindy du 13/11 (demande d'un salarié) : sur les matchs
  // officiels à domicile des AUTRES équipes, affichés via "Matchs officiels
  // du club" (calendar-view.tsx), un adhérent peut se proposer pour
  // l'"Organisation match à domicile" (arbitrage, table de marque,
  // responsable de salle) -- et uniquement celle-là : jamais les besoins
  // bénévoles, le covoiturage ni les présences de l'équipe. Posé
  // uniquement côté client sur ces matchs-là.
  officialsVolunteeringOpen?: boolean;
};

// Un mineur ne peut jamais afficher le badge Bureau (voir bureauRole
// plus bas) : seul critère fiable, contrairement à pending_parent_email
// que l'import remplit pour tout le monde. Date de naissance absente ->
// on ne peut pas prouver qu'il s'agit d'un mineur, donc pas d'exclusion
// par défaut plutôt qu'un faux positif qui masquerait le badge de
// quelqu'un dont la fiche est juste incomplète.
function isMinor(birthDate: string | null): boolean {
  if (!birthDate) return false;
  const birth = localDateFromParts(birthDate);
  if (!birth) return false;
  // "Aujourd'hui" doit être le jour calendaire à Angoulins (Europe/Paris),
  // pas celui du serveur qui exécute ce code — Vercel tourne ses fonctions
  // en UTC. Paris étant en avance sur UTC (+1h/+2h), un `new Date()` lu tel
  // quel resterait sur "hier" pendant l'heure ou les deux qui suivent
  // minuit à Paris, retardant d'un jour le passage à la majorité de
  // quelqu'un qui fête justement son 18e anniversaire ce jour-là.
  const todayParisParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date())
    .split("-")
    .map(Number);
  const [todayYear, todayMonth, todayDay] = todayParisParts; // month: 1-indexé ici
  let age = todayYear - birth.getFullYear();
  const hadBirthdayThisYear =
    todayMonth - 1 > birth.getMonth() ||
    (todayMonth - 1 === birth.getMonth() && todayDay >= birth.getDate());
  if (!hadBirthdayThisYear) age -= 1;
  return age < 18;
}

// Même normalisation que unaccent(lower(trim(...))) côté SQL
// (handle_new_user, auto-liaison parent/coach) — reprise ici en JS pour la
// même raison : deux orthographes différentes du même nom (import FFBB
// sans accent vs saisie clavier avec) ne doivent pas être vues comme deux
// personnes différentes.
const DIACRITICS_PATTERN = new RegExp("[\\u0300-\\u036f]", "g");

function normalizeName(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(DIACRITICS_PATTERN, "")
    .trim()
    .toLowerCase();
}

// Retour de Cindy du 30/08 : décision sur le badge Bureau hérité à tort par
// un majeur (18-19 ans) partageant l'e-mail d'un parent du Bureau — plutôt
// que d'exiger player.profile_id (bloqué : aucun membre du Bureau n'a sa
// fiche reliée à son compte, voir tentative annulée du 17/08), on compare
// le nom de LA FICHE au nom du COMPTE qui porte cet e-mail. Même
// raisonnement que l'auto-liaison parent/coach ailleurs dans ce fichier :
// le nom, pas l'email seul, distingue "c'est bien le titulaire" de "c'est
// juste un proche qui partage l'adresse". Si aucun compte n'existe encore
// pour cet e-mail (Bureau pas encore inscrit) ou que la fiche n'a pas de
// nom, on ne peut pas trancher — le comportement d'avant (email + majeur)
// reste le repli, pour ne pas retirer le badge à tort à quelqu'un dont on
// ne peut pas vérifier le nom.
function bureauFicheMatchesAccountName(
  player: { first_name: string | null; last_name: string | null },
  account: { first_name: string | null; last_name: string | null } | undefined
): boolean {
  if (!account) return true;
  const playerFirst = normalizeName(player.first_name);
  const playerLast = normalizeName(player.last_name);
  const accountFirst = normalizeName(account.first_name);
  const accountLast = normalizeName(account.last_name);
  if (!playerFirst || !playerLast || !accountFirst || !accountLast) return true;
  return playerFirst === accountFirst && playerLast === accountLast;
}

// "Tous les groupes" ne veut plus dire "team_id null" à lui seul depuis
// target_team_ids (20261012000000) : un événement réservé à deux équipes
// a aussi team_id null, mais concerne précisément CES équipes-là, pas tout
// le club — leur montrer "Tous les groupes" serait trompeur. teamsById
// peut être partiel (scope de la requête appelante) : un id absent est
// simplement omis plutôt que de casser l'affichage.
function resolveEventTeamName<T extends { name: string | null }>(
  team: { name: string | null } | null,
  targetTeamIds: string[] | null,
  teamsById: Map<string, T>
): string {
  if (team) return team.name ?? "Équipe";
  if (targetTeamIds && targetTeamIds.length > 0) {
    const names = targetTeamIds
      .map((id) => teamsById.get(id)?.name)
      .filter((n): n is string => Boolean(n));
    return names.length > 0 ? names.join(", ") : "Équipes sélectionnées";
  }
  return "Tout le club";
}

// Retour de Cindy du 2026-08-25 ("Créer un événement" -> "Événement
// payant") : events.collectes est une jointure inverse (collectes.event_id
// -> events.id), donc un tableau côté PostgREST même s'il n'y a jamais
// qu'une seule collecte par événement en pratique — on prend la première.
function resolvePaidInfo(collectes: unknown): {
  isPaid: boolean;
  collecteId: string | null;
  paidAmount: number | null;
  paymentLink: string | null;
  paidParticipants: { id: string; firstName: string | null; lastName: string | null }[];
} {
  const rows = (Array.isArray(collectes) ? collectes : collectes ? [collectes] : []) as {
    id: string;
    prix: number | null;
    payment_link: string | null;
    cotisations: unknown;
  }[];
  if (rows.length === 0) {
    return { isPaid: false, collecteId: null, paidAmount: null, paymentLink: null, paidParticipants: [] };
  }
  // Retour de Cindy du 2026-08-25 ("il faut que l'on comprenne le stage
  // concerné") : liste des joueurs inscrits à la collecte rattachée, pour
  // que la carte de l'événement affiche directement qui est concerné —
  // même jointure inverse que collectes ci-dessus, un niveau plus loin
  // (cotisations.collecte_id -> cotisations.player_id -> players).
  const cotisationRows = (Array.isArray(rows[0].cotisations) ? rows[0].cotisations : []) as {
    players: unknown;
  }[];
  const paidParticipants = cotisationRows
    .map((c) => c.players as { id: string; first_name: string | null; last_name: string | null } | null)
    .filter((p): p is { id: string; first_name: string | null; last_name: string | null } => Boolean(p))
    .map((p) => ({ id: p.id, firstName: p.first_name, lastName: p.last_name }));
  return {
    isPaid: true,
    collecteId: rows[0].id,
    paidAmount: rows[0].prix,
    paymentLink: rows[0].payment_link,
    paidParticipants,
  };
}

// Retour de Cindy du 15/09 ("côté Bureau c'est pareil ! trouve une
// solution") : même correctif que la requête Cotisations plus haut,
// appliqué cette fois aux 6 requêtes d'événements (Bureau/Coach/Famille,
// 2 chacune) qui embarquaient cotisations(players(...)) DANS collectes(...)
// -- Postgres réévaluait toute la chaîne RLS players/team_players pour
// chaque ligne d'événement ayant une collecte liée. cotisations récupérées
// à part, seulement pour les collectes réellement présentes dans le lot
// d'événements chargé (jamais toute la table) -- resolvePaidInfo ci-dessus
// ne change pas, reçoit juste sa "cotisations" reconstituée ici plutôt
// qu'imbriquée par Postgres.
function collecteIdsFromEvents(events: { collectes: unknown }[]): string[] {
  const ids = new Set<string>();
  events.forEach((e) => {
    const rows = Array.isArray(e.collectes) ? e.collectes : e.collectes ? [e.collectes] : [];
    (rows as { id: string }[]).forEach((c) => c.id && ids.add(c.id));
  });
  return Array.from(ids);
}

function attachCotisationsToCollectes(
  collectes: unknown,
  paidParticipantsByCollecteId: Map<string, { players: unknown }[]>
): unknown {
  const rows = Array.isArray(collectes) ? collectes : collectes ? [collectes] : [];
  return rows.map((c) => ({
    ...(c as object),
    cotisations: paidParticipantsByCollecteId.get((c as { id: string }).id) ?? [],
  }));
}

async function fetchPaidParticipantsByCollecteId(
  supabase: Awaited<ReturnType<typeof createClient>>,
  collecteIds: string[],
  dbLimit: Semaphore
): Promise<Map<string, { players: unknown }[]>> {
  const map = new Map<string, { players: unknown }[]>();
  if (collecteIds.length === 0) return map;
  const [{ data }] = await runBatched(
    [
      () =>
        supabase
          .from("cotisations")
          .select("collecte_id, players(id, first_name, last_name)")
          .in("collecte_id", collecteIds),
    ],
    dbLimit
  );
  (data ?? []).forEach((row) => {
    const list = map.get(row.collecte_id) ?? [];
    list.push({ players: row.players });
    map.set(row.collecte_id, list);
  });
  return map;
}

// Plain (non-component) helper so the "now" read doesn't happen inside the
// page component's own render body — matches the existing family-data.ts
// pattern of computing dates in ordinary functions, not inline in JSX/page
// logic.
function findNextEventIdByTeamId(
  eventRows: {
    id: string;
    start_time: string;
    teams: unknown;
    title: string | null;
    event_type: string | null;
    cancelled_at?: string | null;
  }[]
): Map<string, string> {
  const nowTs = Date.now();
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
type RsvpEntry = { status: string | null; companions?: number };

function buildRsvpStatusByEvent(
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

function buildRsvpCounts(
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
function buildCompanionsByPlayer(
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

function buildPresentPlayers(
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
function buildAbsentPlayers(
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
function buildPendingPlayers(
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

async function fetchRsvpsByEvent(
  supabase: Awaited<ReturnType<typeof createClient>>,
  eventIds: string[],
  dbLimit: Semaphore
) {
  if (eventIds.length === 0) return new Map<string, Map<string, RsvpEntry>>();

  // Un .in("event_id", eventIds) direct posait problème dès que eventIds
  // couvrait tout l'historique du club (872 événements le 30/08) : URL
  // trop longue, requête rejetée par Supabase. Le contournement posé alors
  // (fetch de TOUTE la table, filtré en mémoire) fonctionnait, mais un
  // scan complet devient plus lent à mesure que la table grossit — retour
  // de Cindy du 02/09 : Postgres a fini par annuler ces requêtes lui-même
  // ("statement timeout"), avec une vraie page d'erreur ("Internal Server
  // Error") à la clé, puis un deuxième incident le même jour ("mes membres
  // ont disparu") causé par les tranches elles-mêmes, parties toutes en
  // même temps via Promise.all — puis un TROISIÈME incident (retour du
  // 03/09, vrai chargement Coach cette fois) causé par des plafonds locaux
  // (un par bloc) qui s'additionnaient au lieu de partager une seule
  // limite. dbLimit (voir sa création dans DashboardPage) est maintenant
  // LE plafond unique de toute la page, partagé jusqu'ici.
  // Retour de Cindy du 04/09 : ~94 requêtes Supabase distinctes par
  // chargement de tableau de bord (confirmé via l'onglet Observability de
  // Vercel, "External APIs") -- chacune rapide isolément (index/RLS/ANALYZE
  // déjà corrigés), mais leur simple NOMBRE, additionné, explique le temps
  // de chargement encore élevé. 150 (plutôt que 75) : divise par ~2 le
  // nombre de tranches nécessaires pour le même nombre d'événements, sans
  // rien restructurer -- valeur déjà utilisée par le passé sur ce projet,
  // jamais en cause pour une taille d'URL excessive.
  const { data: rsvpRows, errors } = await chunkedQuery(
    eventIds,
    150,
    (chunk) =>
      supabase
        .from("rsvps")
        .select("event_id, player_id, status, companions")
        .in("event_id", chunk),
    dbLimit
  );
  errors.forEach((error) => console.error("[fetchRsvpsByEvent] select rsvps failed (tranche):", error));
  return buildRsvpStatusByEvent(rsvpRows);
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const supabase = await createClient();
  // Retour de Cindy du 03/09 (troisième incident en moins de 24h, cette
  // fois sur un vrai chargement Coach) : UN seul plafond de requêtes
  // simultanées, partagé par TOUTE cette page — Bureau, Coach, Famille,
  // zone prioritaire, comptes rendus, requêtes en tranches — au lieu d'un
  // plafond par bloc qui s'additionnait aux autres (voir Semaphore,
  // lib/batch.ts, pour le détail).
  //
  // Historique du 03/09 (même soirée, deux ajustements successifs) :
  // 1) Remonté de 10 à 13 après avoir posé les index event_id
  //    (20261031090000) et team_players.player_id/team_coaches.coach_id
  //    (20261031110000) : les requêtes seules étaient redevenues rapides,
  //    donc un plafond plus proche des 15 connexions réelles de Supabase
  //    semblait pouvoir redonner du parallélisme sans risque.
  // 2) Redescendu à 6 juste après : preuve par pg_stat_activity, prise
  //    PENDANT un vrai ralentissement, que ce n'est pas le nombre de
  //    connexions qui limite (22 vues, largement sous le plafond) mais la
  //    puissance de calcul réelle de l'offre Nano — 6 à 9 requêtes
  //    event_tasks/event_volunteer_needs tournaient EN MÊME TEMPS, toutes
  //    aussi lentes les unes que les autres (jusqu'à 15s chacune, plutôt
  //    que quelques-unes rapides et le reste en attente). Autoriser plus
  //    de requêtes de front ne les fait pas aller plus vite quand c'est le
  //    calcul qui manque : ça les fait toutes ramer ensemble. Moins de
  //    requêtes en vol à la fois, mais chacune qui a vraiment la place de
  //    finir vite, plutôt que beaucoup qui se traînent ensemble.
  // 3) Remonté à 9 le 04/09, après le passage des tranches de 75 à 150
  //    (event-tasks.ts, event-volunteer-needs.ts, fetchRsvpsByEvent) :
  //    deux fois moins de tranches à faire tenir sous le même plafond, donc
  //    la contention de calcul qui avait justifié la baisse à 6 est moins
  //    probable pour le même volume de travail réel. Confirmé par un test
  //    réseau réel juste après déploiement : "Content Download" 21s -> 12,3s.
  // 4) Testé à 11 juste après, même soirée : régression nette, "Content
  //    Download" repassé à plus d'1 minute (contre 12,3s à 9) — la marge
  //    espérée n'existait pas, la limite réelle est entre 9 et 11.
  //    Redescendu à 9 aussitôt, confirmé comme le meilleur réglage mesuré
  //    ce soir (tranches à 150 comprises). Ne pas remonter au-delà sans
  //    revalider par le même test réseau avant/après.
  const dbLimit = new Semaphore(9);
  // Retour de Cindy du 21/09 ("réduire le nombre de requêtes", suite à
  // l'incident de connexions du 20/09) : club_member_names/club_benevole_names
  // (prénom/nom club entier) étaient interrogées séparément par
  // getEventTasksByEventId (x2, priorityZone + coachOrganisationTasksExtra),
  // getCarpoolOffersByEventId, getVolunteerNeedsByEventId et
  // getMatchOfficialRolesByEventId -- jusqu'à 5 requêtes quasi-identiques
  // par chargement pour le même compte. Résolues UNE fois ici et passées en
  // paramètre partagé à chaque appel (sharedNameByPlayerId/
  // sharedNameByBenevoleId) -- volontairement PAS un cache module-level
  // (unstable_cache) comme celui de getEventRoleTypesCached : cette
  // approche-là avait fait fuiter du code serveur (next/cache,
  // createServiceClient) dans le bundle client via event-volunteer-needs.ts/
  // match-official-roles.ts (aussi importés par des composants client),
  // cassé le site, et été intégralement annulée le 21/09. Une simple
  // promesse locale à ce rendu, jamais importée nulle part, n'a pas ce
  // risque.
  const clubDirectoryPromise: Promise<{
    nameByPlayerId: Map<string, string>;
    nameByBenevoleId: Map<string, string>;
  }> = (async () => {
    const [{ data: memberRows }, { data: benevoleRows }] = await runBatched(
      [
        () => supabase.from("club_member_names").select("id, first_name, last_name"),
        () => supabase.from("club_benevole_names").select("id, first_name, last_name"),
      ],
      dbLimit
    );
    const nameByPlayerId = new Map<string, string>();
    (memberRows ?? []).forEach((row) => {
      nameByPlayerId.set(row.id as string, formatPersonName(row.first_name, row.last_name));
    });
    const nameByBenevoleId = new Map<string, string>();
    (benevoleRows ?? []).forEach((row) => {
      nameByBenevoleId.set(row.id as string, formatPersonName(row.first_name, row.last_name));
    });
    return { nameByPlayerId, nameByBenevoleId };
  })();
  // Retour de Cindy du 03/09 (dernier round de la soirée, "content download"
  // à 30s malgré des requêtes individuelles redevenues rapides) : les 3
  // requêtes "events" de cette page (Bureau/Coach/Famille) n'avaient AUCUN
  // filtre de date -- elles chargeaient les 872 événements de tout
  // l'historique du club depuis sa création, à chaque connexion, pour tout
  // le monde. Cette liste sert ensuite de base à fetchRsvpsByEvent/
  // getVolunteerNeedsByEventId/getEventTasksByEventId/getCarpoolOffersByEventId
  // (voir upcomingEventIds/coachEventIds/familyEvents plus bas) -- gonflant
  // à la fois le nombre de requêtes en tranches ET la taille de la page à
  // construire et transférer (React doit sérialiser des centaines
  // d'événements/présences jamais affichés). 6 mois en arrière + tout
  // l'avenir couvre largement une saison en cours ; l'historique plus
  // ancien n'est plus chargé par défaut ici (à réintroduire plus tard via
  // un onglet "historique" séparé si besoin, pas au chargement du tableau
  // de bord).
  // Composant serveur (pas un hook), exécuté une fois par requête réelle :
  // lire l'heure courante ici est le comportement voulu, pas un effet de
  // bord à masquer.
  const eventsWindowStart = new Date(
    Date.now() - 183 * 24 * 60 * 60 * 1000
  ).toISOString();
  const user = await getCurrentUser();

  if (!user) {
    redirect("/connexion");
  }

  // Club entier, communs aux trois espaces et indépendants de tout le reste
  // (rôle, équipes...) : lancés dès maintenant en arrière-plan, attendus
  // seulement au moment de construire les onglets (voir plus bas) -- ils
  // bloquaient jusqu'ici, chacun à son tour, tout le reste de la page.
  // getActiveFeaturedHighlights jamais mis en cache (contrairement au
  // trombinoscope) pour qu'une affiche expirée/supprimée disparaisse en
  // direct via Realtime (retour de Cindy du 10/11, "Événements à la une").
  const officialsTrombinoscopePromise = getCachedOfficialsTrombinoscopePath();
  const featuredHighlightsPromise = getActiveFeaturedHighlights(supabase);
  // Bannière "Accompagnants" (voir clubHelperEvents tout en bas) : même
  // principe -- deux allers-retours qui s'exécutaient en tout dernier, seuls.
  const openHelperPromise = (async () => {
    const { data: openHelperEventsRaw } = await supabase
      .from("events")
      .select("id, title, event_type, start_time, end_time, salle, location, team_id, teams(name)")
      .eq("event_type", "TRAINING")
      .eq("open_to_club_helpers", true)
      .gte("start_time", new Date().toISOString())
      .order("start_time", { ascending: true });
    const openHelperNeedsByEventId = await getVolunteerNeedsByEventId(
      supabase,
      (openHelperEventsRaw ?? []).map((e) => e.id),
      dbLimit
    );
    return { openHelperEventsRaw, openHelperNeedsByEventId };
  })();

  // Retour de Cindy du 20/09 (panne de connexions) : ce petit groupe de 4
  // requêtes échappait au Semaphore(9) partagé (dbLimit, défini juste
  // au-dessus) -- passé par runBatched pour rester cohérent avec le reste
  // de la page, même s'il est individuellement peu risqué (toujours 4
  // requêtes, jamais un fan-out).
  const [adminResult, coachResult, playerLinksResult, ownPlayerRowResult] =
    await runBatched(
      [
      // En minuscules : club_administrators.email est désormais toujours
      // stocké en minuscules (voir 20260918010000), mais user.email
      // reflète la casse tapée à l'inscription — un .eq() strict aurait pu
      // ne jamais trouver la ligne pour quelqu'un qui s'est inscrit avec
      // une majuscule, et le rendre invisible au Bureau sans aucune erreur.
      () =>
        supabase
          .from("club_administrators")
          .select("role, club_function, access_profile_id")
          .eq("email", (user.email ?? "").toLowerCase())
          .maybeSingle(),
      () =>
        supabase
          .from("team_coaches")
          .select(
            "teams(id, name, category, ffbb_url, ffbb_url_phase2, sort_order, pending_coach_names)"
          )
          .eq("coach_id", user.id),
      () =>
        supabase
          .from("parent_player")
          .select("players(id, first_name, last_name, category, profile_id, avatar_url, archived_at)")
          .eq("parent_id", user.id),
      // This user's own player row, if any (players.profile_id = user.id) —
      // reused below both to also surface teams where THEY are only a
      // pending (not-yet-linked-account) coach, to merge their own
      // player-side calendar into the Coach tab (see ownTeamIds), AND to
      // give them a "Mon espace" tab even with zero children (an adult
      // player registered under their own account — Séniors, Loisirs...
      // — was previously invisible to every branch below and landed on
      // the empty "Aucun espace" message despite being validly linked).
      // team_players(team_id) embarqué dans la même requête (retour de
      // Cindy du 09/11, Julien Ruske/président qui voit un onglet "Mon
      // équipe" alors qu'il n'est rattaché à aucune équipe) : sa fiche
      // players existe bel et bien (licence club "Dirigeant"), mais sans
      // ligne team_players -- `license_type` seul s'est révélé un mauvais
      // signal (Taillandier/Delcroix/Charpenteau ont aussi la licence
      // "Dirigeant" mais appartiennent réellement à une équipe), donc le
      // critère retenu est l'appartenance réelle, pas le libellé de
      // licence. select() imbriqué plutôt qu'une requête séparée après
      // coup : zéro aller-retour de plus, RLS "select team_players for own
      // context" couvre déjà is_own_player(player_id).
      () =>
        supabase
          .from("players")
          .select("id, first_name, last_name, category, profile_id, avatar_url, archived_at, team_players(team_id)")
          .eq("profile_id", user.id)
          .maybeSingle(),
      ],
      dbLimit
    );

  logQueryErrors("détection de rôle", {
    adminResult,
    coachResult,
    playerLinksResult,
    ownPlayerRowResult,
  });

  const isAdmin = Boolean(adminResult.data);
  let ownPlayerId = ownPlayerRowResult.data?.id ?? null;

  // Profil d'accès sur-mesure (retour de Cindy du 05/09, étape 3) : si CE
  // compte Bureau a un access_profile_id, son espace Bureau ne doit
  // afficher que les briques cochées pour ce profil-là -- null reste
  // "Bureau complet", exactement le comportement d'avant cette fonctionnalité.
  // Une seule petite requête de plus, seulement pour les rares comptes
  // Bureau restreints (jamais pour Coach/Famille, jamais pour un Bureau
  // complet) -- pas la peine de la batcher avec runBatched plus bas.
  let viewerAllowedBriques: string[] | null = null;
  if (isAdmin && adminResult.data?.access_profile_id) {
    const { data: viewerBriquesData, error: viewerBriquesError } = await supabase
      .from("access_profile_briques")
      .select("brique")
      .eq("profile_id", adminResult.data.access_profile_id);
    if (viewerBriquesError) {
      console.error("[dashboard] lecture des briques du profil d'accès a échoué:", viewerBriquesError);
    }
    viewerAllowedBriques = (viewerBriquesData ?? []).map((b) => b.brique);
  }

  type CoachedTeam = {
    id: string;
    name: string | null;
    category: string | null;
    ffbb_url: string | null;
    ffbb_url_phase2?: string | null;
    sort_order: number | null;
    pending_coach_names: string | null;
  };

  // A coach assignment made from a member's fiche lands in team_coaches
  // (coach_id = profiles.id) when that member's player row was already
  // linked to a real account at the time, or in team_pending_coaches
  // (player_id-keyed) otherwise — see member-detail-modal.tsx's handleSave.
  // If this user's own player row wasn't linked yet when they were assigned
  // as coach of a team, that assignment would only show up here, so it
  // must be merged in too, or the whole Coach tab (and every team they
  // coach) would silently stay invisible to them despite being a real,
  // designated coach.
  const pendingCoachResult = ownPlayerId
    ? await supabase
        .from("team_pending_coaches")
        .select(
          "teams(id, name, category, ffbb_url, ffbb_url_phase2, sort_order, pending_coach_names)"
        )
        .eq("player_id", ownPlayerId)
    : { data: [] as { teams: unknown }[], error: null };
  logQueryErrors("détection de rôle (coach en attente)", { pendingCoachResult });

  const seenCoachedTeamIds = new Set<string>();
  const coachedTeams = [
    ...(coachResult.data ?? []),
    ...(pendingCoachResult.data ?? []),
  ]
    .map((row) => row.teams as unknown as CoachedTeam | null)
    .filter((t): t is CoachedTeam => Boolean(t))
    .filter((t) => {
      if (seenCoachedTeamIds.has(t.id)) return false;
      seenCoachedTeamIds.add(t.id);
      return true;
    })
    .sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999));
  const isCoach = coachedTeams.length > 0;

  // Retour de Cindy du 30/09 ("un coach ou une personne du bureau sans
  // compte joueur doit pouvoir répondre présent/absent... pas les parents
  // qui s'inscrivent et ne sont pas membres") : uniquement pour un compte
  // Bureau (isAdmin) ou Coach (isCoach) qui n'a encore AUCUNE fiche joueur
  // -- jamais pour un simple compte Famille/Parent, qui ne passe jamais par
  // cette branche (isAdmin et isCoach y sont alors tous deux faux). Même
  // policy RLS "insert own or child players" (profile_id = auth.uid()) déjà
  // en place, jamais modifiée -- juste jusqu'ici jamais déclenchée pour ce
  // cas précis. Une seule fois : la prochaine visite retrouve directement
  // cette fiche via ownPlayerRowResult plus haut, jamais de re-création.
  // Catégorie "z.Sénior" reprise telle quelle de Christian Devillers (coach
  // U9 Mixte, même cas déjà traité à la main par le Bureau) -- même
  // convention déjà établie pour un adulte sans équipe joueur, pas une
  // nouvelle catégorie inventée ici.
  if (!ownPlayerId && (isAdmin || isCoach)) {
    const { data: viewerProfile, error: viewerProfileError } = await supabase
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", user.id)
      .single();
    if (viewerProfileError) {
      console.error("[dashboard] lecture du profil (auto-création fiche) a échoué:", viewerProfileError);
    } else if (viewerProfile) {
      const { data: createdPlayer, error: createPlayerError } = await supabase
        .from("players")
        .insert({
          profile_id: user.id,
          first_name: viewerProfile.first_name ?? "",
          last_name: viewerProfile.last_name ?? "",
          category: "z.Sénior",
          registration_email: user.email ?? null,
        })
        .select("id")
        .single();
      if (createPlayerError) {
        console.error("[dashboard] création de la fiche joueur (Bureau/Coach) a échoué:", createPlayerError);
      } else if (createdPlayer) {
        ownPlayerId = createdPlayer.id;
      }
    }
  }

  // Comptes rendus (retour de Cindy du 2026-09-01) : jamais pour un simple
  // parent/joueur, seulement Bureau et/ou Coach. RLS filtre déjà tout
  // (Bureau voit tout ; un coach voit Mairies/Bureau/CD17-Ligue et TOUS les
  // comptes rendus COACH, retour explicite de Cindy — la modification/
  // suppression, elle, reste réservée à l'auteur ou au Bureau, voir
  // canEditRow dans club-reports-section.tsx).
  //
  // Retour de Cindy du 2026-09-02 ("connexions très longues") : ces 3
  // allers-retours (la liste, puis les auteurs, puis les liens de fichiers)
  // étaient attendus ici, bloquant tout le reste de la page derrière eux à
  // chaque connexion Bureau/Coach — même bug déjà corrigé le 22/08 pour
  // adminPromise/coachPromise/familyPromise (voir leur commentaire plus
  // bas) : démarré ici en arrière-plan, réellement attendu beaucoup plus
  // loin, aux côtés de ces trois mêmes promesses. Les deux étapes internes
  // (liens de fichiers, noms d'auteurs) ne dépendent l'une de l'autre en
  // rien non plus — lancées ensemble plutôt qu'à la queue leu leu.
  let clubReports: ClubReport[] = [];
  const clubReportsPromise = (async () => {
    if (!isAdmin && !isCoach) return;
    // Retour de Cindy du 20/09 (panne de connexions) : cette requête et le
    // petit groupe juste en dessous échappaient au Semaphore(9) partagé.
    const releaseClubReports = await dbLimit.acquire();
    let clubReportsResult;
    try {
      clubReportsResult = await supabase
        .from("club_reports")
        .select("id, category, title, report_date, body, created_by, file_path, updated_at")
        .order("report_date", { ascending: false })
        // Retour de l'audit du 05/10 ("il faut revoir les requêtes") :
        // jamais purgé (règle CLAUDE.md), donc grossit chaque saison --
        // sans limite, chaque chargement du Tableau de bord Bureau/Coach
        // redemandait TOUT l'historique et régénérait une URL signée pour
        // CHAQUE fichier jamais déposé, même les plus anciens. 300 lignes
        // couvre très largement plusieurs saisons (quelques comptes rendus
        // par mois, 4 catégories) sans jamais rien supprimer en base --
        // seulement moins chargé par défaut.
        .limit(300);
    } finally {
      releaseClubReports();
    }
    const { data: clubReportsData, error: clubReportsError } = clubReportsResult;
    if (clubReportsError) {
      console.error("[dashboard] lecture club_reports échouée:", clubReportsError);
    }
    const filePaths = (clubReportsData ?? [])
      .map((r) => r.file_path)
      .filter((p): p is string => Boolean(p));
    const authorIds = Array.from(
      new Set((clubReportsData ?? []).map((r) => r.created_by).filter((id): id is string => Boolean(id)))
    );
    const [signedUrlsResult, authorProfilesResult] = await runBatched(
      [
        () =>
          filePaths.length > 0
            ? supabase.storage.from("club-report-files").createSignedUrls(filePaths, 3600)
            : Promise.resolve({ data: [] as { path: string | null; signedUrl: string }[], error: null }),
        () =>
          authorIds.length > 0
            ? supabase.from("profiles").select("id, first_name, last_name").in("id", authorIds)
            : Promise.resolve({ data: [] as { id: string; first_name: string | null; last_name: string | null }[], error: null }),
      ],
      dbLimit
    );
    if (signedUrlsResult.error) {
      console.error("[dashboard] génération des liens club-report-files échouée:", signedUrlsResult.error);
    }
    if (authorProfilesResult.error) {
      console.error("[dashboard] résolution des auteurs de club_reports échouée:", authorProfilesResult.error);
    }
    // .path (pas l'index) : createSignedUrls ne garantit pas de renvoyer
    // ses résultats dans le même ordre que les chemins demandés.
    const fileUrlByPath = new Map<string, string>();
    (signedUrlsResult.data ?? []).forEach((s) => {
      if (s.signedUrl && s.path) fileUrlByPath.set(s.path, s.signedUrl);
    });
    const authorNameById = new Map<string, string>();
    (authorProfilesResult.data ?? []).forEach((p) => {
      authorNameById.set(p.id, formatPersonName(p.first_name, p.last_name, "Membre"));
    });
    clubReports = (clubReportsData ?? []).map((r) => ({
      id: r.id,
      category: r.category as ClubReport["category"],
      title: r.title,
      reportDate: r.report_date,
      body: r.body,
      createdBy: r.created_by,
      authorName: r.created_by ? (authorNameById.get(r.created_by) ?? null) : null,
      filePath: r.file_path,
      fileUrl: r.file_path ? (fileUrlByPath.get(r.file_path) ?? null) : null,
      updatedAt: r.updated_at,
    }));
  })();

  // Retour de Cindy du 05/09 (Basile : "Mes enfants" affichait SA PROPRE
  // équipe Séniors M, calendrier vide) : une ligne parent_player où
  // parent_id est ÉGAL au profile_id du joueur lié -- quelqu'un enregistré
  // comme le parent de sa propre fiche joueur, ce qui n'a aucun sens
  // (probablement un reliquat du rattachement automatique parent/joueur
  // partageant le même compte, voir 2026-08-22). Sans ce filtre, cette
  // fiche apparaissait deux fois : correctement comme "Mon équipe"
  // (ownPlayerRow, profile_id = user.id) ET, à tort, comme "un enfant" via
  // ce lien parent_player erroné -- toujours exclue ici, quelle que soit la
  // donnée côté parent_player : une fiche dont le profile_id est le sien
  // est TOUJOURS "Mon équipe", jamais "Mes enfants".
  const linkedChildRows = (playerLinksResult.data ?? [])
    .map((link) => link.players as unknown as PlayerRow | null)
    .filter((p): p is PlayerRow => Boolean(p))
    .filter((p) => p.profile_id !== user.id);
  // Membre archivé = accès suspendu (retour de Cindy du 18/11, Alyssa LE
  // MUEY partie et remboursée) : sa fiche disparaît de l'espace de ses
  // parents et de son propre compte. Un parent dont TOUS les enfants sont
  // archivés (et sans autre rôle) voit le message "accès suspendu" plus bas.
  const childPlayerRows = linkedChildRows.filter((p) => !p.archived_at);
  // Un adulte inscrit lui-même (Séniors, Loisirs...) n'apparaît dans
  // aucune ligne parent_player : sans ce merge, il n'a ni enfant ni
  // équipe coachée ni accès Bureau, donc zéro onglet — voir le
  // commentaire sur ownPlayerRowResult plus haut.
  const ownPlayerRowRaw = ownPlayerRowResult.data as PlayerRow | null;
  const ownPlayerRow = ownPlayerRowRaw?.archived_at ? null : ownPlayerRowRaw;
  const onlyArchivedLinks =
    childPlayerRows.length === 0 &&
    !ownPlayerRow &&
    (linkedChildRows.some((p) => p.archived_at) || Boolean(ownPlayerRowRaw?.archived_at));
  const playerRows =
    ownPlayerRow && !childPlayerRows.some((p) => p.id === ownPlayerRow.id)
      ? [...childPlayerRows, ownPlayerRow]
      : childPlayerRows;
  // Licenciés de ce compte (ses enfants, lui-même) -- "Combien de personnes
  // vous accompagnent ?" (retour de Cindy du 19/11), voir companionsFamilyIds.
  const familyPlayerIdSet = new Set(playerRows.map((p) => p.id));
  const players = playerRows.map((p) => ({
    id: p.id,
    name: p.first_name ? formatFirstName(p.first_name) : "Joueur",
    category: p.category,
    isSelf: p.profile_id === user.id,
    avatarUrl: p.avatar_url,
  }));

  // Équipes de chaque fiche liée (soi + enfants) : UNE requête partagée,
  // lancée tout de suite, plutôt qu'une requête par fiche redemandée à trois
  // endroits (onglet "Mes enfants", prochaine convocation, bloc Famille) --
  // CLAUDE.md §6.
  const playerTeamIdsPromise: Promise<Map<string, string[]>> = (async () => {
    const byPlayer = new Map<string, string[]>();
    if (players.length === 0) return byPlayer;
    const [{ data, error }] = await runBatched(
      [
        () =>
          supabase
            .from("team_players")
            .select("player_id, team_id")
            .in(
              "player_id",
              players.map((p) => p.id)
            ),
      ],
      dbLimit
    );
    if (error) console.error("[dashboard] équipes des fiches liées :", error);
    (data ?? []).forEach((r) => {
      const list = byPlayer.get(r.player_id) ?? [];
      list.push(r.team_id);
      byPlayer.set(r.player_id, list);
    });
    return byPlayer;
  })();

  // Retour de Cindy du 04/09 ("il a trois espaces, pourquoi ça bug") : un
  // compte qui cumule Bureau + Coach + Famille faisait construire et
  // envoyer les TROIS espaces en entier à chaque connexion, alors qu'un
  // seul est regardé à la fois (DashboardTabs, plus bas, se contentait de
  // les cacher/afficher côté client, tous déjà là). Repéré via un compte
  // à un seul espace toujours rapide contre le même compte à trois espaces
  // systématiquement lent, indépendamment de tous les autres correctifs de
  // la soirée (index, sécurité, tranches...).
  //
  // Ici, en amont de adminPromise/coachPromise/familyPromise : décider
  // lequel des espaces éligibles est "actif" pour CETTE requête, à partir
  // du paramètre d'URL ?tab=... posé par DashboardTabs au clic (voir ce
  // fichier). Seul l'espace actif sera réellement calculé plus bas ; les
  // autres gardent juste leur bouton (visible, cliquable) mais un contenu
  // vide tant qu'on n'a pas cliqué dessus. Un compte à un seul espace
  // éligible n'est JAMAIS concerné (activeTab tombe toujours sur cet
  // unique espace) : zéro changement de comportement pour lui.
  //
  // Éligibilité calculée avec des données déjà connues à ce stade (isAdmin,
  // isCoach, ownPlayerId, players) — sans attendre aucune des trois grosses
  // promesses -- volontairement approximative pour "children" (le vrai
  // filtre "doublon avec une équipe déjà coachée" ne s'applique qu'une fois
  // cet onglet réellement actif et familyPromise exécutée en entier ; ici,
  // ça ne sert qu'à décider si le bouton doit apparaître ou non).
  // Retour de Cindy du 09/11 : ownPlayerId !== null ne suffit plus seul --
  // voir le commentaire sur la requête ownPlayerRowResult plus haut
  // (fiche "Dirigeant" sans équipe réelle). ownTeamMemberships vient de la
  // même requête déjà exécutée, aucun aller-retour de plus.
  const ownTeamMemberships = (ownPlayerRowResult.data as { team_players?: { team_id: string }[] } | null)?.team_players ?? [];
  const hasOwnTeamTab = ownPlayerId !== null && ownTeamMemberships.length > 0;
  // Retour de Cindy du 05/09 (Basile, qui coache déjà toutes les équipes
  // de ses deux enfants) : la première version de ce contrôle ("y a-t-il ne
  // serait-ce qu'un enfant ?") ne suffisait pas -- si le VRAI filtre plus
  // bas (doublon avec une équipe déjà coachée, voir myChildrenRsvpPlayers)
  // finit par tous les exclure, l'onglet apparaissait quand même, vide, sans
  // rien à montrer. Reproduit ici ce même filtre, tôt et à moindre coût
  // (une requête légère par enfant candidat -- pas tout familyPromise) pour
  // que le bouton lui-même n'existe pas quand il n'y a vraiment rien
  // derrière.
  const coachedTeamIds = new Set(coachedTeams.map((t) => t.id));
  const childCandidates = players.filter((p) => !p.isSelf);
  let hasChildrenTab = false;
  if (childCandidates.length > 0) {
    // Retour de Cindy du 20/09 (panne de connexions) : un fan-out en
    // Promise.all brut, une requête par enfant candidat, échappait au
    // Semaphore(9) partagé.
    const teamIdsByPlayer = await playerTeamIdsPromise;
    hasChildrenTab = childCandidates.some((p) => {
      const teamIds = teamIdsByPlayer.get(p.id) ?? [];
      return !(teamIds.length > 0 && teamIds.every((id) => coachedTeamIds.has(id)));
    });
  }
  const eligibleTabKeys = [
    isAdmin && "admin",
    isCoach && "coach",
    hasOwnTeamTab && "own-team",
    hasChildrenTab && "children",
  ].filter((k): k is string => Boolean(k));
  const resolvedSearchParams = await searchParams;
  const requestedTab =
    typeof resolvedSearchParams.tab === "string" ? resolvedSearchParams.tab : null;
  const activeTab =
    requestedTab && eligibleTabKeys.includes(requestedTab)
      ? requestedTab
      : (eligibleTabKeys[0] ?? null);
  // Un seul espace éligible : jamais de distinction actif/inactif à faire,
  // tout se calcule comme avant. Ces trois booléens décident, une fois pour
  // toutes, quel(s) bloc(s) font vraiment leur travail lourd pour CETTE
  // requête -- réutilisés à la fois pour les gardes de adminPromise/
  // coachPromise/familyPromise ET pour la réutilisation Bureau -> Coach
  // (bureauDataLoaded : coachPromise ne peut piocher dans adminTeamsRaw
  // etc. QUE si le bloc Bureau a réellement tourné, pas juste si isAdmin
  // est vrai -- sinon un compte Bureau+Coach qui regarde l'onglet Coach
  // lirait des tableaux vides puisque adminPromise n'aurait rien rempli).
  const onlyOneEspace = eligibleTabKeys.length <= 1;
  const bureauDataLoaded = isAdmin && (onlyOneEspace || activeTab === "admin");
  // Retour de Cindy du 13/09 (bandeau "Cette semaine" vide sur l'onglet
  // Bureau pour un compte qui cumule Bureau + Coach ou Bureau + joueur) :
  // showHeaderWeekBanner (plus bas, même condition : isCoach ||
  // players.length > 0) reste vrai quel que soit l'onglet actif -- normal,
  // c'est un résumé "en un coup d'œil" -- mais ces deux gardes ne
  // calculaient coachEvents/familyEvents que si l'onglet correspondant
  // était RÉELLEMENT affiché. Sur l'onglet Bureau, ni "coach" ni
  // "own-team"/"children" n'est actif : le bandeau affichait "Rien de
  // prévu" non pas faute d'événement, mais faute d'avoir jamais chargé la
  // donnée. bureauDataLoaded rouvre donc aussi ces deux blocs -- seul ce
  // cumul précis (Bureau + Coach/joueur, sur l'onglet Bureau) coûte une
  // requête de plus, et profite au passage du mécanisme de réutilisation
  // déjà en place juste au-dessus (coachPromise pioche dans les données
  // Bureau déjà chargées dès que bureauDataLoaded est vrai). Tous les
  // autres comptes (un seul rôle, ou cumul sans Bureau) restent gouvernés
  // par la même règle qu'avant -- pas de retour à la lenteur du 04/09.
  const coachDataActive = isCoach && (onlyOneEspace || activeTab === "coach" || bureauDataLoaded);
  const familyDataActive =
    players.length > 0 &&
    (onlyOneEspace || activeTab === "own-team" || activeTab === "children" || bureauDataLoaded);

  // Tableau de bord Bureau (club entier) : ne dépend de rien d'autre que de
  // l'onglet actif -- lancé dès maintenant, en parallèle de tout le reste,
  // au lieu d'attendre la fin de adminPromise/coachPromise/familyPromise
  // (il démarrait jusqu'ici tout en bas de la page, seul).
  const adminDashboardSummaryPromise =
    isAdmin && activeTab === "admin"
      ? getSpaceDashboardSummary(supabase, null, "bureau", [], dbLimit)
      : null;
  // Même principe pour le Coach, démarré dans coachPromise dès que ses
  // équipes sont connues (voir plus bas).
  let coachDashboardSummaryPromise: Promise<SpaceDashboardSummary> | null = null;
  // Et pour "Mon équipe"/"Mes enfants" : ne dépend que des équipes de
  // chaque fiche (playerTeamIdsPromise) et du catalogue en cache -- mêmes
  // sous-ensembles que myTeamRsvpPlayers/myChildrenRsvpPlayers plus bas
  // (soi seul / enfants hors équipes déjà coachées), enrichis de leurs
  // équipes sœurs (retour de Cindy du 30/09).
  const familyDashboardSummaryPromise: Promise<SpaceDashboardSummary> | null =
    activeTab === "own-team" || activeTab === "children"
      ? Promise.all([playerTeamIdsPromise, getCachedTeams()]).then(([teamIdsByPlayer, teamsRes]) => {
          const clubTeams = teamsRes.data ?? [];
          const subset = players
            .map((p) => ({ id: p.id, name: p.name, isSelf: p.isSelf, teamIds: teamIdsByPlayer.get(p.id) ?? [] }))
            .filter((p) =>
              activeTab === "own-team"
                ? p.isSelf
                : !p.isSelf && !(p.teamIds.length > 0 && p.teamIds.every((id) => coachedTeamIds.has(id)))
            );
          const baseIds = Array.from(new Set(subset.flatMap((p) => p.teamIds)));
          const siblings = Array.from(
            new Set(
              clubTeams
                .filter((t) => baseIds.includes(t.id))
                .flatMap((t) => getSiblingTeamIds(t, clubTeams))
            )
          ).filter((id) => !baseIds.includes(id));
          return getSpaceDashboardSummary(
            supabase,
            [...baseIds, ...siblings],
            "family",
            subset,
            dbLimit,
            false,
            siblings
          );
        })
      : null;

  // Retour de Cindy du 05/09 ("le calendrier ralentit tout") : les
  // entraînements récurrents (2-3 par semaine et par équipe, toute la
  // saison à venir) dominent largement le volume d'événements chargés --
  // les matchs, eux, restent peu nombreux (1-2 par équipe et par mois).
  // Seuls les entraînements sont désormais bornés autour du mois affiché
  // (?month=... posé par calendar-view.tsx au clic sur les flèches, même
  // principe que ?tab=... plus haut) ; matchs et autres événements
  // ponctuels restent chargés en entier comme avant -- la vue "Résultats"
  // (calendar-view.tsx) en a besoin sur toute la saison, pas juste le mois
  // affiché dans la grille.
  const requestedMonth =
    typeof resolvedSearchParams.month === "string" ? resolvedSearchParams.month : null;
  const now = new Date();
  // Période chargée autour de ce mois : voir src/lib/trainings-window.ts. Le
  // calendrier la reçoit (TrainingsWindowProvider plus bas) pour ne redemander
  // la page que si le mois voulu n'y est pas déjà.
  const { start: trainingsWindowStart, end: trainingsWindowEnd } = computeTrainingsWindow(
    requestedMonth,
    now,
    isAdmin
  );

  // Ces quatre requêtes ne dépendent que de valeurs déjà connues à ce stade
  // (players, coachedTeams, isAdmin/coachedTeamIds) — jamais les unes des
  // autres — donc parties en même temps plutôt qu'à la queue leu leu.
  // C'est cette chaîne de petites requêtes séquentielles, répétée à chaque
  // clic (voir router.refresh() dans toute l'appli), qui rendait chaque
  // action perceptiblement lente.
  //
  // Toute cette "zone prioritaire" (retour de Cindy du 02/09, connexions
  // Famille/Enfant très lentes) tournait ensuite en bloquant : un
  // `await` de plus au tout premier niveau de la fonction, AVANT même que
  // adminPromise/coachPromise/familyPromise ne soient définies plus bas —
  // donc avant qu'elles ne commencent à s'exécuter, alors qu'elles n'ont
  // besoin de rien de ce qui suit ici. Comme les quatre autres promesses
  // différées de cette page, elle démarre maintenant en même temps
  // qu'elles (voir priorityZonePromise, rejointe au même
  // "await Promise.all(...)" plus bas) au lieu de les faire toutes
  // attendre son tour.
  const priorityZonePromise = (async () => {
  // Retour de Cindy du 20/09 (panne de connexions, "corrige le nombre de
  // requêtes envoyées") : ce bloc tourne pour TOUT compte, sans garde de
  // rôle, et ses deux fan-outs (un par enfant lié, un par équipe coachée)
  // envoyaient jusqu'ici chacun 2-3 requêtes PAR élément en Promise.all
  // brut, hors du Semaphore(9) partagé (dbLimit) -- pour un compte à
  // plusieurs enfants/équipes, largement de quoi dépasser le nombre de
  // connexions disponibles à lui seul. runBatched(..., dbLimit) plafonne
  // maintenant le nombre d'enfants/équipes traités en même temps, exactement
  // comme les autres gros lots de cette page -- même résultat, mêmes
  // données, juste borné.
  const [
    convocationCardsRaw,
    eventRoleTypes,
    sponsorDisplayRes,
  ] = await runBatched(
    [
    // Priority zone: next convocation per linked player.
    // Seul event.id sert ensuite (priorityEventIds) : le statut de présence
    // que chaque carte relisait ici n'était plus lu par personne depuis le
    // retrait de la carte "Prochaine convocation" -- une requête de moins
    // par fiche, et les équipes viennent de playerTeamIdsPromise (partagée).
    async () => {
      const teamIdsByPlayer = await playerTeamIdsPromise;
      return runBatched(
        players.map((p) => async () => {
          const event = await getNextEventForTeams(supabase, teamIdsByPlayer.get(p.id) ?? []);
          return event ? { player: p, event } : null;
        }),
        dbLimit
      );
    },
    // Catalogue des roles d organisation, commun au club et lu par les
    // trois espaces. Version mise en cache 60s (voir getEventRoleTypesCached,
    // event-tasks.ts) : identique pour tout le monde, pas la peine de la
    // redemander à Supabase à chaque chargement.
    () => getEventRoleTypesCached(),
    // Retour de Cindy du 29/08 : logo+nom+lien affichés dans tous les
    // espaces (jamais le contrat ni les coordonnées de contact, réservés à
    // la table sponsors elle-même, Bureau uniquement) — vue dédiée
    // (sponsor_display) plutôt qu'une policy RLS plus étroite sur la table
    // complète, même principe que family_teammate_roster.
    () =>
      supabase
        .from("sponsor_display")
        .select("id, name, logo_url, website_url, offer_text, contact_phone")
        .order("sort_order", { ascending: true }),
    ],
    dbLimit
  );

  logQueryErrors("commun (sponsors)", { sponsorDisplayRes });

  const sponsorDisplay: SponsorDisplay[] = (sponsorDisplayRes.data ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    logoUrl: s.logo_url,
    websiteUrl: s.website_url,
    offerText: s.offer_text,
    contactPhone: s.contact_phone,
  }));

  const convocationCards = convocationCardsRaw.filter(
    (c): c is NonNullable<typeof c> => Boolean(c)
  );

  // Retour de Cindy du 07/09 ("j'ai les convocations de Basile en tant que
  // joueur dans ses équipes coachées et n'apparaissent pas dans son
  // équipe") : ownPlayerNextEvent, calculé ici puis fusionné dans
  // "Planning & Rôles" (ajouté le 2026-08-20), a été retiré -- il faisait
  // apparaître la même carte de convocation personnelle à l'identique quel
  // que soit le filtre d'équipe coachée sélectionné, comme si elle
  // "suivait" le mauvais onglet. Cette convocation reste bien visible à sa
  // vraie place : l'onglet "Mon équipe" du coach (voir CoachView).

  // Match-day parent tasks (jerseys/snacks/carpool) for every event shown
  // in the priority zone above.
  const priorityEventIds = Array.from(new Set(convocationCards.map((c) => c.event.id)));

  // Les deux ne dépendent que de priorityEventIds, déjà résolu juste
  // au-dessus.
  //
  // Un troisième calcul vivait ici (convocationRosterByEventId, le roster
  // de chaque carte "Prochaine convocation" de l'espace Famille) — retiré
  // avec la carte elle-même (retour de Cindy du 2026-08-23, "on simplifie
  // le visuel") : plus aucun appelant n'en avait besoin, autant ne plus
  // faire l'appel getTeamRoster correspondant à chaque chargement du
  // tableau de bord.
  const { nameByPlayerId: priorityZoneNameByPlayerId } = await clubDirectoryPromise;
  const [eventTasksByEventId, carpoolOffersByEventId] = await Promise.all([
    getEventTasksByEventId(supabase, priorityEventIds, dbLimit, priorityZoneNameByPlayerId),
    getCarpoolOffersByEventId(supabase, priorityEventIds, dbLimit, priorityZoneNameByPlayerId),
  ]);

  return {
    convocationCards,
    eventRoleTypes,
    sponsorDisplay,
    eventTasksByEventId,
    carpoolOffersByEventId,
  };
  })();

  let adminTeams: TeamWithMembers[] = [];
  // Retour de Cindy du 05/10 ("trombinoscope... accès facile pour chaque
  // match officiel") : chemin résolu par équipe (mère ou héritée d'une
  // mère), pour que calendar-view.tsx affiche le lien sur la carte de
  // match sans avoir à recalculer la famille d'équipes lui-même -- clé
  // = team.id de N'IMPORTE QUELLE équipe du club (mère ou déclinaison).
  const adminTrombinoscopeByTeamId: Record<string, string | null> = {};
  let allProfilesForAdmin: Person[] = [];
  let adminCotisations: AdminCotisation[] = [];
  let adminCollectes: AdminCollecte[] = [];
  let adminCategoryTariffs: AdminCategoryTariff[] = [];
  let adminUpcomingEvents: AdminUpcomingEvent[] = [];
  let adminVolunteerNeedsByEventId: Record<string, VolunteerNeed[]> = {};
  let adminMatchOfficialRolesByEventId: Record<string, MatchOfficialAssignment[]> = {};
  // "Bilan de la saison" (retour de Cindy du 24/09) : présences à plat
  // (event:player -> statut) et bénévolat cumulé par joueur, club entier.
  // const, pas let : remplie par mutation (bracket assignment) plus bas,
  // jamais réaffectée en bloc.
  const adminRsvpStatusByKey: Record<string, string> = {};
  let adminSeasonVolunteerTallyByPlayerId: Record<string, SeasonVolunteerTally> = {};
  let adminSeasonVolunteerGuestEntries: SeasonGuestVolunteer[] = [];
  let adminMembers: AdminMember[] = [];
  let adminSponsors: AdminSponsor[] = [];
  let adminFeaturedHighlights: AdminFeaturedHighlight[] = [];
  let adminInventoryItems: AdminInventoryItem[] = [];
  let adminPenalites: AdminPenalite[] = [];
  let adminBuvette: AdminBuvette[] = [];
  let adminAccessProfiles: AdminAccessProfile[] = [];
  let adminUnlinkedAccounts: UnlinkedAccount[] = [];
  // The Membres table's team pickers (filter + "Modifier le profil") only
  // offer teams with a sort_order set — any future leftover/legacy import
  // row without one is excluded here (though still visible in the
  // Équipes tab) until it's renamed into the canonical order, the same
  // way z.Sénior/U18/U13 became Séniors M/U18M/U13M.
  let canonicalTeamRefs: AdminMemberTeam[] = [];
  const adminContactPhoneByPlayerId: Record<string, string> = {};
  // Retour d'audit du 30/08 : côté Coach, un enfant sans e-mail
  // d'inscription ni secondaire affiche quand même l'e-mail de son
  // parent relié en dépannage (coachContactEmailByPlayerId) — jamais
  // reporté ici, alors que team-card.tsx (utilisé par les deux espaces)
  // sait déjà s'en servir. Même construction que le téléphone juste
  // au-dessus.
  const adminContactEmailByPlayerId: Record<string, string> = {};
  // Défaut prudent : tant que le Bureau n'a pas explicitement activé un
  // envoi automatique (ou tant que la migration club_settings n'est pas
  // encore posée), les crons restent inactifs — voir /api/cron/bureau-
  // alerts et /api/cron/match-reminders.
  let adminAutomationSettings: Record<AutomationKey, boolean> = {
    match_reminder_enabled: false,
    expiry_alert_enabled: false,
    cotisation_relance_enabled: false,
    volunteer_need_alerts_enabled: false,
    // true par défaut (contrairement aux autres) : c'est le comportement
    // déjà en place pour tout le monde avant ce réglage -- jamais un
    // opt-in comme les crons ci-dessus, un opt-out explicite du Bureau.
    bureau_sees_all_organisation_needs: true,
  };

  // Les trois blocs ci-dessous (Bureau, Coach, Famille) tournaient jusqu'ici
  // en séquence — if (isAdmin) {...} PUIS if (isCoach) {...} PUIS
  // if (players.length > 0) {...} — alors qu'ils sont totalement
  // indépendants : aucun ne lit une variable produite par un autre (voir
  // recherche faite avant ce correctif). Un compte qui cumule plusieurs
  // rôles (Cindy elle-même : Bureau ET parente) payait donc la SOMME des
  // trois chargements au lieu du plus lent des trois — un contributeur
  // réel et évitable à la lenteur du "chargement de ton espace" sur
  // mobile (retour de Cindy du 2026-08-22). Chaque bloc est encapsulé
  // tel quel (aucune ligne de logique changée à l'intérieur) dans une
  // IIFE async assignée à une promesse, les trois promesses étant
  // attendues ensemble juste avant le premier endroit qui a besoin de
  // leur résultat (voir "await Promise.all([adminPromise..." plus bas).
  // Retour de Cindy du 04/09 : un compte qui cumule Bureau + Coach (ou +
  // Famille) déclenchait deux fois la même lecture de teams/team_players/
  // team_coaches/team_pending_coaches -- le Bureau charge déjà TOUT
  // (aucun filtre), donc c'est forcément un sur-ensemble de ce dont
  // coachPromise/familyPromise ont besoin. Exposées ici (brutes, avant
  // toute mise en forme) pour que ces deux blocs puissent, seulement
  // quand isAdmin est vrai, filtrer ces données déjà en mémoire au lieu
  // de les redemander à la base -- aucun changement pour un compte à un
  // seul espace (ces variables restent vides, jamais lues).
  let adminTeamsRaw: {
    id: string;
    name: string | null;
    category: string | null;
    ffbb_url: string | null;
    ffbb_url_phase2?: string | null;
    sort_order: number | null;
    pending_coach_names: string | null;
    trombinoscope_path?: string | null;
    is_demo?: boolean | null;
  }[] = [];
  let adminTeamPlayersRaw: { team_id: string; player_id: string; position: string | null; is_burned: boolean }[] = [];
  let adminTeamCoachesRaw: { team_id: string; coach_id: string }[] = [];
  let adminTeamPendingCoachesRaw: { team_id: string; player_id: string }[] = [];

  const adminPromise = (async () => {
  if (bureauDataLoaded) {
    const [
      teamsRes,
      playersRes,
      profilesRes,
      teamPlayersRes,
      teamCoachesRes,
      cotisationsRes,
      collectesRes,
      upcomingEventsRes,
      upcomingTrainingsRes,
      parentPlayerRes,
      clubAdminsRes,
      teamPendingCoachesRes,
      cotisationPaymentsRes,
      categoryTariffsRes,
      clubSettingsRes,
      sponsorsRes,
      featuredHighlightsAdminRes,
      inventoryRes,
      penalitesRes,
      buvetteRes,
      accessProfilesRes,
      cotisationAidsRes,
      cotisationRefundsRes,
    ] = await runBatched(
      [
        // Mis en cache 45s (voir reference-cache.ts) : liste d'équipes
        // identique pour tout le club, redemandée jusqu'ici à chaque
        // ouverture de l'onglet Bureau alors qu'elle change rarement.
        () => getCachedTeams(),
        () =>
          supabase
            .from("players")
            .select(
              "id, first_name, last_name, profile_id, pending_parent_email, birth_date, category, sex, registration_email, registration_phone, address, postal_code, city, secondary_email, mother_phone, father_phone, other_phones, secondary_address, license_type, membership_type, fbi_status, medical_notes, other_notes, image_rights, player_charter_accepted, parent_charter_accepted, license_number, license_expires_at, medical_certificate_expires_at, archived_at, last_child_login_at, is_salarie"
            )
            .order("first_name"),
        () =>
          supabase
            .from("profiles")
            .select("id, first_name, last_name, phone, email, last_login_at")
            .order("first_name"),
        () =>
          supabase
            .from("team_players")
            .select("team_id, player_id, position, is_burned"),
        () => supabase.from("team_coaches").select("team_id, coach_id"),
        () =>
          supabase
            .from("cotisations")
            .select(
              // Retour de Cindy du 15/09 ("ultra long à charger") : cet
              // embed players(...team_players(teams(...))) forçait Postgres
              // à réévaluer toute la chaîne de policies RLS (is_own_player/
              // is_my_child_team/is_coach_anywhere/...) POUR CHAQUE ligne de
              // cotisations -- 10,7s mesurées en base pour seulement 132
              // lignes (~80ms de calcul de permissions par ligne, vu dans
              // les journaux Postgres). joueurs/équipes déjà chargés par
              // ailleurs dans ce même lot (playersRes/teamPlayersRes/
              // teamsRes) : réunis en mémoire juste avant adminCotisations
              // plus bas, jamais réévalués via un embed imbriqué.
              "id, saison, prix, remise, paiement, statut, mode_paiement, player_id, guest_name, collecte_id, created_at, added_manually, verifiee_le, collectes(id, name, type)"
            )
            .order("saison", { ascending: false })
            // Retour de l'audit du 08/10 : aucune limite sur cette requête,
            // qui grossira saison après saison. Plafond défensif (même
            // principe que club_reports .limit(300) plus haut) -- l'ordre
            // desc garantit que ce sont les saisons les PLUS ANCIENNES qui
            // seraient tronquées en premier si ce plafond était un jour
            // atteint, jamais la saison en cours (clubStatusByPlayerId a
            // justement besoin de la ligne la plus récente par joueur).
            .limit(1000),
        () =>
          supabase
            .from("collectes")
            .select(
              // teams(category, name) en plus (retour de Cindy du 25/10,
              // "on ne fait pas le distingo si on regarde tous les
              // stages créés") : même embed à deux niveaux déjà utilisé
              // ailleurs dans ce fichier (events -> teams), juste un
              // niveau de plus ici (collectes -> events -> teams) --
              // aucune requête supplémentaire, l'équipe de l'événement
              // lié arrive dans ce même select groupé.
              "id, name, type, prix, event_id, event_date, payment_link, group_label, events(start_time, teams(category, name))"
            )
            .order("created_at", { ascending: false }),
        // Matchs, tournois, stages... — chargés en entier (comme avant),
        // exclut désormais les entraînements récurrents (voir
        // upcomingTrainingsRes juste après) pour ne plus faire porter tout
        // le poids de la saison à ce seul "select".
        () =>
          supabase
            .from("events")
            .select(
              EVENTS_SELECT_COLUMNS
            )
            .neq("event_type", "TRAINING")
            .gte("start_time", eventsWindowStart)
            .order("start_time", { ascending: true }),
        // Entraînements récurrents uniquement, bornés au mois affiché (voir
        // trainingsWindowStart/End plus haut) -- rechargé au clic sur les
        // flèches du calendrier (calendar-view.tsx), pas toute la saison à
        // chaque connexion.
        () =>
          supabase
            .from("events")
            .select(
              EVENTS_SELECT_COLUMNS
            )
            .eq("event_type", "TRAINING")
            .gte("start_time", trainingsWindowStart)
            .lte("start_time", trainingsWindowEnd)
            .order("start_time", { ascending: true }),
        () => supabase.from("parent_player").select("parent_id, player_id"),
        () => supabase.from("club_administrators").select("email, club_function, access_profile_id"),
        () => supabase.from("team_pending_coaches").select("team_id, player_id"),
        () =>
          supabase
            .from("cotisation_payments")
            .select("id, cotisation_id, amount, mode, detail, expected_cash_date, paid_at")
            .order("paid_at", { ascending: false }),
        // Mis en cache 45s (voir reference-cache.ts) : tarifs par catégorie,
        // identiques pour tout le club, ajustés seulement quelques fois par
        // saison.
        () => getCachedCategoryTariffs(),
        () =>
          supabase
            .from("club_settings")
            .select(
              "match_reminder_enabled, expiry_alert_enabled, cotisation_relance_enabled, volunteer_need_alerts_enabled, bureau_sees_all_organisation_needs"
            )
            .eq("id", true)
            .maybeSingle(),
        // Table complète (contrat + coordonnées de contact) réservée au
        // Bureau (voir policy "admin manage sponsors") — jamais exposée à
        // Coach/Famille. L'affichage logo+nom dans ces espaces lit une vue
        // séparée, sponsor_display (voir sponsorDisplayRes plus bas), qui
        // ne porte aucune de ces deux colonnes.
        () =>
          supabase
            .from("sponsors")
            .select(
              "id, name, contact_name, contact_email, contact_phone, renewal_date, notes, logo_url, website_url, contract_type, sort_order, offer_text"
            )
            // Retour de Cindy du 29/08 : trié par ordre d'affichage choisi
            // (flèches monter/descendre, sponsors-manager.tsx) plutôt que
            // par date de renouvellement — cette liste doit refléter
            // exactement l'ordre montré partout ailleurs pour que les
            // flèches aient un sens.
            .order("sort_order", { ascending: true }),
        // Retour de Cindy du 10/11 ("Événements à la une") : liste COMPLÈTE
        // (actives + expirées) pour l'écran de gestion
        // (featured-highlights-manager.tsx, Bureau uniquement) --
        // distincte de featuredHighlights plus haut (club entier, actives
        // seulement, lue hors de ce bloc Bureau-only).
        () =>
          supabase
            .from("featured_highlights")
            .select("id, title, image_url, link_url, event_id, end_date, sort_order, events(title)")
            .order("sort_order", { ascending: true }),
        // Retour de Cindy du 16/10 ("Inventaire") : liste libre de matériel
        // club, club entier (jamais filtrée par équipe) — même table pour
        // le Bureau et les coachs (voir le bloc Coach plus bas).
        () => supabase.from("inventory_items").select("id, name, quantity").order("name"),
        // Toutes les pénalités du club — le Bureau les gère toutes (onglet
        // Pénalités, à côté de Stages & Événements Payants).
        () =>
          supabase
            .from("penalites")
            .select("id, player_id, amount, notes, penalite_date, statut, paid_at, payment_link, players(first_name, last_name)")
            .order("penalite_date", { ascending: false }),
        // Recette buvette, jour par jour (retour de Cindy du 25/10) --
        // Bureau seul, jamais lié à un joueur.
        () =>
          supabase
            .from("buvette_entries")
            .select("id, buvette_date, card_amount, cash_amount, other_amount, notes")
            .order("buvette_date", { ascending: false }),
        // Profils d'accès sur-mesure (retour de Cindy du 05/09) : liste des
        // profils et de leurs briques, pour l'écran de gestion et pour
        // remplir le sélecteur "Étendue de l'accès" dans la fiche membre.
        // Mis en cache 45s (voir reference-cache.ts) : profils d'accès,
        // identiques pour tout le Bureau, créés/modifiés rarement.
        () => getCachedAccessProfiles(),
        // Suivis comptables (retour de Cindy du 18/11) : deux requêtes en
        // tout, jamais une par cotisation.
        () =>
          supabase
            .from("cotisation_aids")
            .select("id, cotisation_id, kind, code, amount, status, batch")
            .order("created_at", { ascending: true }),
        () =>
          supabase
            .from("cotisation_refunds")
            .select("id, cotisation_id, amount, reason, rib_received, status, done_at, import_key")
            .order("created_at", { ascending: true }),
      ],
      // dbLimit (voir sa définition plus haut) : UN seul plafond partagé
      // avec tous les autres blocs de cette page (Coach, Famille, les
      // requêtes en tranches...) — retour de Cindy du 03/09, incident
      // causé par des plafonds séparés qui s'additionnaient au lieu de
      // partager une seule limite.
      dbLimit
    );

    // Exposées pour coachPromise/familyPromise (voir leur commentaire) --
    // avant tout filtrage/mise en forme, telles que reçues de la base.
    adminTeamsRaw = teamsRes.data ?? [];
    adminTeamPlayersRaw = teamPlayersRes.data ?? [];
    adminTeamCoachesRaw = teamCoachesRes.data ?? [];
    adminTeamPendingCoachesRaw = teamPendingCoachesRes.data ?? [];

    logQueryErrors("Bureau", {
      teamsRes,
      playersRes,
      profilesRes,
      teamPlayersRes,
      teamCoachesRes,
      cotisationsRes,
      collectesRes,
      upcomingEventsRes,
      upcomingTrainingsRes,
      parentPlayerRes,
      clubAdminsRes,
      teamPendingCoachesRes,
      cotisationPaymentsRes,
      categoryTariffsRes,
      clubSettingsRes,
      sponsorsRes,
      inventoryRes,
      penalitesRes,
      accessProfilesRes,
      cotisationAidsRes,
      cotisationRefundsRes,
    });

    // is_demo (retour de Cindy du 11/11, "des faux entraînements/matchs...
    // non visible par notre vraie appli ?") : is_club_admin() autorise déjà
    // le Bureau à lire TOUS les événements sans restriction d'équipe (RLS
    // "select events (consolidated)", voulu pour l'accès 100% club -- voir
    // CLAUDE.md §3) -- les deux requêtes events ci-dessus (matchs/
    // entraînements) ne filtrent donc par aucune équipe non plus,
    // contrairement à adminTeams/adminMembers déjà protégés. Calculé une
    // seule fois ici, réutilisé pour le filtre juste en dessous ET pour
    // celui d'adminMembers plus loin (teamsById), plutôt que recalculé.
    const demoTeamIds = new Set(
      (teamsRes.data ?? []).filter((t) => t.is_demo).map((t) => t.id)
    );

    const clubSettingsRow = clubSettingsRes.data as Record<AutomationKey, boolean> | null;
    adminAutomationSettings = {
      match_reminder_enabled: Boolean(clubSettingsRow?.match_reminder_enabled),
      expiry_alert_enabled: Boolean(clubSettingsRow?.expiry_alert_enabled),
      cotisation_relance_enabled: Boolean(clubSettingsRow?.cotisation_relance_enabled),
      volunteer_need_alerts_enabled: Boolean(clubSettingsRow?.volunteer_need_alerts_enabled),
      bureau_sees_all_organisation_needs: clubSettingsRow?.bureau_sees_all_organisation_needs ?? true,
    };

    const bureauRoleByEmailLower = new Map(
      (
        clubAdminsRes.data as
          | { email: string; club_function: string | null; access_profile_id: string | null }[]
          | null
          ?? []
      ).map((a) => [a.email.trim().toLowerCase(), a.club_function ?? "Membre du Bureau"])
    );
    // Profil d'accès sur-mesure de ce compte Bureau (voir AdminAccessProfile
    // plus haut) -- null = "Bureau complet", comportement inchangé.
    const accessProfileIdByEmailLower = new Map(
      (
        clubAdminsRes.data as
          | { email: string; club_function: string | null; access_profile_id: string | null }[]
          | null
          ?? []
      ).map((a) => [a.email.trim().toLowerCase(), a.access_profile_id])
    );
    // Retour de Cindy du 30/08 : sert à distinguer "cette fiche EST le
    // membre du Bureau" de "cette fiche partage juste son email" (voir
    // bureauFicheMatchesAccountName) — le nom du compte qui porte cet
    // e-mail, pas celui de la fiche players qui pourrait être un proche.
    const profileNameByEmailLower = new Map(
      (profilesRes.data ?? [])
        .filter((p) => (p as { email: string | null }).email)
        .map((p) => [
          (p as { email: string }).email.trim().toLowerCase(),
          {
            first_name: (p as { first_name: string | null }).first_name,
            last_name: (p as { last_name: string | null }).last_name,
          },
        ])
    );

    const playersById = new Map(
      (playersRes.data ?? []).map((p) => [
        p.id,
        p as Person & { birth_date: string | null },
      ])
    );
    const profilesById = new Map(
      (profilesRes.data ?? []).map((p) => [p.id, p as Person])
    );
    const phoneByProfileId = new Map(
      (profilesRes.data ?? []).map((p) => [
        p.id,
        (p as { phone: string | null }).phone,
      ])
    );
    const emailByProfileId = new Map(
      (profilesRes.data ?? []).map((p) => [
        p.id,
        (p as { email: string | null }).email,
      ])
    );

    // Retour de Cindy du 05/10 ("dans équipe je ne vois toujours pas la
    // flamme") : is_burned vit sur LA ligne team_players de l'équipe "1"
    // précisément (voir burnedByPlayerId plus bas, même règle du 30/09) --
    // un joueur comme Raphaël LAMOURET, inscrit à la fois sur l'équipe mère
    // "U13M" ET sa déclinaison "U13M-1", n'a is_burned=true QUE sur la
    // ligne U13M-1. La carte d'équipe affichée depuis la section "U13M"
    // lisait jusqu'ici tp.is_burned de CETTE ligne précise (toujours faux)
    // au lieu du statut du JOUEUR -- la flamme doit être visible partout où
    // son nom apparaît, pas seulement sur la section de sa vraie équipe.
    // Même agrégat "OU logique sur toutes ses lignes" que burnedByPlayerId
    // plus bas, calculé ici en premier (ne dépend que de teamPlayersRes,
    // déjà en mémoire, aucune requête de plus) pour que rosterByTeam puisse
    // déjà s'en servir.
    const burnedByPlayerId = new Map<string, boolean>();
    (teamPlayersRes.data ?? []).forEach((tp) => {
      if (tp.is_burned) burnedByPlayerId.set(tp.player_id, true);
    });

    const rosterByTeam = new Map<string, RosterPlayer[]>();
    (teamPlayersRes.data ?? []).forEach((tp) => {
      const player = playersById.get(tp.player_id);
      if (!player) return;
      const list = rosterByTeam.get(tp.team_id) ?? [];
      list.push({
        id: player.id,
        first_name: player.first_name,
        last_name: player.last_name,
        position: tp.position,
        nextEventStatus: null,
        birthDate: player.birth_date,
        isBurned: burnedByPlayerId.get(tp.player_id) ?? false,
        isArchived: Boolean((player as { archived_at?: string | null }).archived_at),
      });
      rosterByTeam.set(tp.team_id, list);
    });

    // Réunion (retour de Cindy du 16/09) : "attendus" = tout le Bureau
    // automatiquement (club_administrators), via sa propre fiche joueur --
    // jamais une équipe, une Réunion n'en a pas (voir eventRoster plus
    // bas). Tous les membres actuels du Bureau ont une fiche joueur
    // (confirmé avec Cindy) ; un futur membre purement administratif
    // sans fiche n'apparaîtrait simplement pas ici, sans erreur.
    const playerByProfileId = new Map(
      (playersRes.data ?? [])
        .filter((p) => p.profile_id)
        .map((p) => [p.profile_id as string, p])
    );
    const profileIdByEmailLower = new Map(
      (profilesRes.data ?? []).map((p) => [
        ((p as { email: string | null }).email ?? "").toLowerCase(),
        p.id,
      ])
    );
    const bureauRoster: RosterPlayer[] = (clubAdminsRes.data ?? [])
      .map((admin) => {
        const profileId = profileIdByEmailLower.get((admin.email ?? "").toLowerCase());
        const player = profileId ? playerByProfileId.get(profileId) : undefined;
        if (!player) return null;
        const roster: RosterPlayer = {
          id: player.id,
          first_name: player.first_name,
          last_name: player.last_name,
          position: null,
          nextEventStatus: null,
          birthDate: player.birth_date,
        };
        return roster;
      })
      .filter((p): p is RosterPlayer => p !== null);

    // Retour de Cindy du 16/09 ("Coachs seuls") : même principe que
    // bureauRoster ci-dessus, mais pour "attendus" = tous les coachs du
    // club (dédupliqués -- un même coach de plusieurs équipes ne doit
    // apparaître qu'une fois), via team_coaches.coach_id qui référence
    // déjà directement profiles.id (pas de détour par l'email comme pour
    // le Bureau).
    const coachRoster: RosterPlayer[] = Array.from(
      new Set((teamCoachesRes.data ?? []).map((tc) => tc.coach_id))
    )
      .map((coachId) => playerByProfileId.get(coachId))
      .filter((player): player is NonNullable<typeof player> => Boolean(player))
      .map((player) => ({
        id: player.id,
        first_name: player.first_name,
        last_name: player.last_name,
        position: null,
        nextEventStatus: null,
        birthDate: player.birth_date,
      }));

    // Matchs/événements ponctuels (upcomingEventsRes) + entraînements du
    // mois affiché (upcomingTrainingsRes, voir sa requête plus haut) --
    // recombinés ici une fois pour toutes, avant tout calcul qui dépendait
    // auparavant d'une seule liste complète. Sans ça, "prochain événement"
    // juste en dessous sauterait un entraînement pourtant plus proche que
    // le prochain match.
    const adminEventsData = [
      ...(upcomingEventsRes.data ?? []),
      ...(upcomingTrainingsRes.data ?? []),
    ]
      .filter((e) => !e.team_id || !demoTeamIds.has(e.team_id))
      .sort((a, b) => a.start_time.localeCompare(b.start_time));

    // Each team's next upcoming event (adminEventsData is ordered
    // ascending) drives the roster table's "Statut Présence" badge, so a
    // coach/Bureau can see at a glance who's confirmed for the next match
    // without drilling into the calendar.
    const adminNextEventIdByTeamId = findNextEventIdByTeamId(adminEventsData);
    const adminNextEventIds = Array.from(adminNextEventIdByTeamId.values());
    // Les trois lignes ci-dessous ne dépendent que des ids déjà connus
    // (adminEventsData, résolu plus haut dans le gros Promise.all) —
    // lancées ensemble ici puis attendues chacune à son point d'usage plus
    // bas, au lieu de trois allers-retours séquentiels entrecoupés de
    // calculs synchrones. Même correctif que coachPromise (Stage D),
    // creusé suite au retour de Cindy sur la lenteur de connexion.
    const upcomingEventIds = adminEventsData.map((e) => e.id);
    const upcomingEventIdSet = new Set(upcomingEventIds);
    // Retour de Cindy du 20/09 (panne de connexions) : requête brute hors
    // Semaphore(9) partagé -- acquire/release manuels puisque sa promesse
    // est réutilisée plus loin (pas un simple élément de groupe).
    const adminNextEventRsvpPromise =
      adminNextEventIds.length > 0
        ? (async () => {
            const release = await dbLimit.acquire();
            try {
              return await supabase
                .from("rsvps")
                .select("player_id, status, event_id")
                .in("event_id", adminNextEventIds);
            } finally {
              release();
            }
          })()
        : Promise.resolve({
            data: [] as { player_id: string; status: string; event_id: string }[],
            error: null,
          });
    const rsvpsByEventPromise = fetchRsvpsByEvent(supabase, upcomingEventIds, dbLimit);
    // "Bilan de la saison" vue Bureau (retour de Cindy du 24/09, refonte
    // "Organisation & Bilan") : club entier, sur les mêmes eventIds que le
    // reste de ce bloc -- aucune requête de plus que celles déjà prévues
    // pour les besoins/rôles officiels juste en dessous.
    const adminSeasonVolunteerTallyPromise = getSeasonVolunteerTallyByEventIds(
      supabase,
      upcomingEventIds,
      dbLimit
    );
    const adminVolunteerNeedsPromise = clubDirectoryPromise.then(({ nameByPlayerId, nameByBenevoleId }) =>
      getVolunteerNeedsByEventId(supabase, upcomingEventIds, dbLimit, nameByPlayerId, nameByBenevoleId)
    );
    // "Organisation match à domicile" (retour de Cindy du 17/09) : même
    // schéma que adminVolunteerNeedsPromise juste au-dessus.
    const adminMatchOfficialRolesPromise = clubDirectoryPromise.then(({ nameByPlayerId }) =>
      getMatchOfficialRolesByEventId(supabase, upcomingEventIds, dbLimit, nameByPlayerId)
    );
    // Retour de Cindy du 15/09 ("côté Bureau c'est pareil") : voir
    // fetchPaidParticipantsByCollecteId plus haut -- remplace l'embed
    // cotisations(players(...)) retiré des 2 requêtes d'événements
    // ci-dessus, seulement pour les collectes réellement présentes ici.
    const adminPaidParticipantsPromise = fetchPaidParticipantsByCollecteId(
      supabase,
      collecteIdsFromEvents(adminEventsData),
      dbLimit
    );
    const adminNextEventRsvpRes = await adminNextEventRsvpPromise;
    logQueryErrors("Bureau (prochain événement)", { adminNextEventRsvpRes });
    const adminNextEventRsvpRows = adminNextEventRsvpRes.data;
    // Clé "event_id:player_id", pas juste player_id : un joueur inscrit
    // dans deux équipes a un "prochain événement" différent pour chacune,
    // donc potentiellement deux statuts différents. Une clé par joueur
    // seul écrasait l'un des deux et affichait le même statut sur les
    // deux équipes.
    const adminNextEventStatusByKey = new Map(
      (adminNextEventRsvpRows ?? []).map((r) => [`${r.event_id}:${r.player_id}`, r.status])
    );
    rosterByTeam.forEach((list, teamId) => {
      const nextEventId = adminNextEventIdByTeamId.get(teamId);
      list.forEach((p) => {
        p.nextEventStatus = nextEventId
          ? (adminNextEventStatusByKey.get(`${nextEventId}:${p.id}`) ?? null)
          : null;
      });
    });

    const coachesByTeam = new Map<string, Person[]>();
    (teamCoachesRes.data ?? []).forEach((tc) => {
      const coach = profilesById.get(tc.coach_id);
      if (!coach) return;
      const list = coachesByTeam.get(tc.team_id) ?? [];
      list.push(coach);
      coachesByTeam.set(tc.team_id, list);
    });

    // Same source of truth as the Membres table's amber "en attente" Coach
    // badge (team_pending_coaches), just grouped the other way round (by
    // team instead of by player) so the Équipes tab's Coach section can
    // show these named-but-not-yet-linked coaches too, instead of relying
    // on the separate, no-longer-kept-in-sync teams.pending_coach_names
    // free-text column.
    const pendingCoachesByTeam = new Map<string, Person[]>();
    (teamPendingCoachesRes.data ?? []).forEach((tpc) => {
      const player = playersById.get(tpc.player_id);
      if (!player) return;
      const list = pendingCoachesByTeam.get(tpc.team_id) ?? [];
      list.push(player);
      pendingCoachesByTeam.set(tpc.team_id, list);
    });

    // Retour de Cindy du 05/10 ("trombinoscope, un par équipe mère") :
    // résolu une fois ici pour tout le club (teamsRes.data, déjà chargé,
    // aucune requête de plus) -- une déclinaison (ex. "U13M-1") hérite du
    // chemin de sa mère ("U13M") via getTrombinoscopeTeamId.
    const trombinoscopePathByOwnerId = new Map(
      (teamsRes.data ?? []).map((t) => [t.id, t.trombinoscope_path ?? null])
    );
    (teamsRes.data ?? []).forEach((t) => {
      const ownerId = getTrombinoscopeTeamId(t, teamsRes.data ?? []);
      adminTrombinoscopeByTeamId[t.id] = trombinoscopePathByOwnerId.get(ownerId) ?? null;
    });

    // is_demo (retour de Cindy du 11/11, "ça ne doit pas apparaître dans
    // notre application de tous les jours") : seul endroit où un filtre
    // explicite est nécessaire -- canonicalTeamRefs/le catalogue club-wide
    // côté Coach/Famille (allClubTeamsRes, plus bas) excluent déjà toute
    // équipe sans sort_order, et l'équipe démo n'en a volontairement
    // jamais. Ce tableau-ci (TeamManager, onglet "Équipes" du Bureau),
    // lui, ne filtrait rien du tout sur sort_order -- l'équipe démo y
    // apparaîtrait donc sans ce filtre dédié.
    adminTeams = (teamsRes.data ?? [])
      .filter((t) => !t.is_demo)
      .map((t) => ({
        id: t.id,
        name: t.name,
        category: t.category,
        ffbb_url: t.ffbb_url,
        ffbb_url_phase2: t.ffbb_url_phase2,
        ffbb_last_synced_at: t.ffbb_last_synced_at,
        players: rosterByTeam.get(t.id) ?? [],
        coaches: coachesByTeam.get(t.id) ?? [],
        pendingCoaches: pendingCoachesByTeam.get(t.id) ?? [],
        pendingCoachNames: t.pending_coach_names,
        photoUrl: t.photo_url,
      }));
    allProfilesForAdmin = profilesRes.data ?? [];
    // Équipes démo (retour de Cindy du 18/11, "tout ce qui concerne la démo,
    // non visible") : elles ont un sort_order mais n'apparaissent nulle part
    // côté Bureau (cases d'équipes de la fiche membre, filtres, tarifs...).
    // Le compte démo lui-même n'est pas un compte Bureau.
    canonicalTeamRefs = (teamsRes.data ?? [])
      .filter((t) => t.sort_order !== null && !t.is_demo)
      .map((t) => ({ id: t.id, name: t.name, category: t.category }));

    (parentPlayerRes.data ?? []).forEach((pp) => {
      const phone = phoneByProfileId.get(pp.parent_id);
      if (phone) adminContactPhoneByPlayerId[pp.player_id] = phone;
      const email = emailByProfileId.get(pp.parent_id);
      if (email) adminContactEmailByPlayerId[pp.player_id] = email;
    });

    const teamsById = new Map(
      (teamsRes.data ?? []).map((t) => [
        t.id,
        { id: t.id, name: t.name, category: t.category },
      ])
    );
    // demoTeamIds déjà calculé plus haut (juste après logQueryErrors,
    // réutilisé ici pour la même raison : un joueur compte comme démo
    // seulement si TOUTES ses équipes le sont -- même logique que le
    // filtre "doublon équipe coachée" de myChildrenRsvpPlayers plus bas,
    // appliqué à is_demo plutôt qu'à coachedTeamIds).
    const teamsByPlayerId = new Map<string, AdminMemberTeam[]>();
    // burnedByPlayerId (agrégat OU sur toutes les lignes du joueur) est
    // déjà calculé plus haut, avant rosterByTeam -- voir son commentaire.
    (teamPlayersRes.data ?? []).forEach((tp) => {
      const team = teamsById.get(tp.team_id);
      if (!team) return;
      const list = teamsByPlayerId.get(tp.player_id) ?? [];
      list.push(team);
      teamsByPlayerId.set(tp.player_id, list);
    });
    // Retour de Cindy du 29/10 ("je veux qu'il soit en U13M en haut à
    // droite, comme les autres") : team_players n'a aucune colonne d'ordre
    // -- sans tri explicite, l'équipe affichée en premier (member.teams[0],
    // utilisée par le sous-titre de la fiche ET par le détachement
    // principale/déclinaisons de member-detail-modal.tsx) dépend de l'ordre
    // d'écriture en base, pas de la vraie hiérarchie équipe mère/
    // déclinaisons -- repéré sur plusieurs joueurs de U13M-2 (dont Adam
    // CORCY, dont la ligne U13M-2 existait avant que sa ligne U13M ne soit
    // rattrapée aujourd'hui), pas seulement un cas isolé. sortTeamsByGroup
    // (lib/teams.ts, déjà utilisée ailleurs pour ce même regroupement
    // mère/déclinaisons) rend ça déterministe : la mère (rang 0) passe
    // toujours avant ses déclinaisons, quel que soit l'ordre d'écriture.
    teamsByPlayerId.forEach((list, playerId) => {
      teamsByPlayerId.set(playerId, sortTeamsByGroup(list));
    });
    // Un joueur sans la moindre équipe (ex. fiche "Dirigeant") n'est
    // jamais démo par ce seul fait -- seule une équipe explicitement
    // démo (ou une union exclusivement démo) le qualifie, voir demoTeamIds
    // plus haut.
    const demoPlayerIds = new Set(
      Array.from(teamsByPlayerId.entries())
        .filter(([, teams]) => teams.length > 0 && teams.every((t) => demoTeamIds.has(t.id)))
        .map(([playerId]) => playerId)
    );
    // "Comptes à rattacher" (audit des connexions du 12/11) : calculé en
    // mémoire depuis les tables déjà chargées ci-dessus, aucune requête en
    // plus -- voir lib/unlinked-accounts.ts.
    adminUnlinkedAccounts = computeUnlinkedAccounts({
      players: playersRes.data ?? [],
      profiles: profilesRes.data ?? [],
      parentLinks: parentPlayerRes.data ?? [],
      coachLinks: teamCoachesRes.data ?? [],
      adminEmails: (clubAdminsRes.data ?? []).map((a) => a.email),
      excludedPlayerIds: demoPlayerIds,
    });
    const parentIdsByPlayerId = new Map<string, string[]>();
    (parentPlayerRes.data ?? []).forEach((pp) => {
      const list = parentIdsByPlayerId.get(pp.player_id) ?? [];
      list.push(pp.parent_id);
      parentIdsByPlayerId.set(pp.player_id, list);
    });
    // Dernière connexion réelle (compte Supabase Auth) de CETTE fiche —
    // jamais celle d'un parent : un enfant sans compte propre (géré par PIN,
    // un mécanisme totalement séparé) n'a donc jamais de valeur ici, ce qui
    // est le comportement honnête attendu.
    const lastLoginByProfileId = new Map(
      (profilesRes.data ?? []).map((p) => [
        p.id,
        (p as { last_login_at: string | null }).last_login_at,
      ])
    );

    // Équipes coachées, rattachées au COMPTE de la fiche et non à son
    // e-mail. Une famille partage une seule adresse : rapprocher par
    // e-mail faisait hériter l'enfant des équipes de son parent coach —
    // Léonie affichait les badges de Basile, et le bouton "enregistrer"
    // ne pouvait rien retirer puisqu'elle n'a jamais eu ce rôle.
    const coachTeamsByProfileId = new Map<string, AdminMemberTeam[]>();
    (teamCoachesRes.data ?? []).forEach((tc) => {
      const team = teamsById.get(tc.team_id);
      if (!team) return;
      const list = coachTeamsByProfileId.get(tc.coach_id) ?? [];
      list.push(team);
      coachTeamsByProfileId.set(tc.coach_id, list);
    });

    // Display-only: named coaches without a real account yet, designated
    // directly on their own player row via team_pending_coaches — a
    // many-to-many join (mirroring team_coaches) since a team can have
    // more than one pending co-coach.
    const pendingCoachTeamsByPlayerId = new Map<string, AdminMemberTeam[]>();
    (teamPendingCoachesRes.data ?? []).forEach((tpc) => {
      const team = teamsById.get(tpc.team_id);
      if (!team) return;
      const list = pendingCoachTeamsByPlayerId.get(tpc.player_id) ?? [];
      list.push(team);
      pendingCoachTeamsByPlayerId.set(tpc.player_id, list);
    });

    // cotisationsRes is ordered by saison desc, so the first row seen per
    // player is their most recent season's club status. Skip collecte-linked
    // rows (stage/event/boutique) — those aren't the season membership.
    // Retour de Cindy du 18/11 : "Statut Club" de la fiche membre calculé à
    // partir des montants, comme sur la page Cotisations (computeStatus) --
    // la valeur enregistrée au départ n'était jamais mise à jour (2 membres
    // tout payé affichaient encore "EN_ATTENTE"). "Offert" et les statuts
    // écrits à la main (ex. "Ne souhaite plus s'engager") sont gardés tels
    // quels ; libellés lisibles plutôt que les codes internes.
    const clubStatusByPlayerId = new Map<string, string | null>();
    (cotisationsRes.data ?? []).forEach((c) => {
      const playerId = (c as { player_id: string | null }).player_id;
      if (!playerId || c.collecte_id || clubStatusByPlayerId.has(playerId)) return;
      const row = c as { statut: string | null; prix: number | null; remise: number | null; paiement: number | null };
      const stored = row.statut;
      let label: string | null;
      if (stored === "OFFERT") {
        label = "Offert";
      } else if (stored === "PAYE_A_VERIFIER") {
        // "Payé (-)" du Bureau (retour de Cindy du 18/11).
        label = "Payé (écart à vérifier)";
      } else if (stored === null || stored === "PAYE" || stored === "EN_ATTENTE" || stored === "PARTIEL") {
        const dueAmount = Math.max(0, (row.prix ?? 0) - (row.remise ?? 0));
        const paid = row.paiement ?? 0;
        label = dueAmount <= 0 || paid >= dueAmount ? "Payé" : paid > 0 ? "Partiel" : "En attente";
      } else {
        label = stored;
      }
      clubStatusByPlayerId.set(playerId, label);
    });

    adminMembers = (playersRes.data ?? [])
      .filter((row) => !demoPlayerIds.has((row as { id: string }).id))
      .map((row) => {
      const player = row as {
        id: string;
        first_name: string | null;
        last_name: string | null;
        profile_id: string | null;
        pending_parent_email: string | null;
        birth_date: string | null;
        category: string | null;
        sex: string | null;
        registration_email: string | null;
        registration_phone: string | null;
        address: string | null;
        postal_code: string | null;
        city: string | null;
        secondary_email: string | null;
        mother_phone: string | null;
        father_phone: string | null;
        other_phones: string | null;
        secondary_address: string | null;
        license_type: string | null;
        membership_type: string | null;
        fbi_status: string | null;
        medical_notes: string | null;
        other_notes: string | null;
        image_rights: string | null;
        player_charter_accepted: string | null;
        parent_charter_accepted: string | null;
        license_number: string | null;
        license_expires_at: string | null;
        medical_certificate_expires_at: string | null;
        archived_at: string | null;
        last_child_login_at: string | null;
        is_salarie: boolean | null;
      };
      // Exclude self-link rows: a self-registered adult player is linked to
      // their own parent_player row, which isn't a "parent" for display.
      const parentIds = (parentIdsByPlayerId.get(player.id) ?? []).filter(
        (pid) => pid !== player.profile_id
      );
      const contactProfileId = player.profile_id ?? parentIds[0] ?? null;
      // This row's own registration_email — the field the Bureau edits per
      // member — must win over a linked account's email, for the same
      // reason as phone below: for a child, contactProfileId resolves to
      // the PARENT's account, so favoring it would shadow an email that
      // is genuinely the child's own (e.g. Léonie has her own email,
      // distinct from her parent's login) behind the parent's address.
      const memberEmail =
        player.registration_email ??
        (contactProfileId ? emailByProfileId.get(contactProfileId) : null) ??
        null;
      return {
        id: player.id,
        firstName: player.first_name,
        lastName: player.last_name,
        birthDate: player.birth_date,
        category: player.category,
        sex: player.sex,
        registrationEmail: player.registration_email,
        registrationPhone: player.registration_phone,
        address: player.address,
        postalCode: player.postal_code,
        city: player.city,
        secondaryEmail: player.secondary_email,
        motherPhone: player.mother_phone,
        fatherPhone: player.father_phone,
        otherPhones: player.other_phones,
        secondaryAddress: player.secondary_address,
        licenseType: player.license_type,
        membershipType: player.membership_type,
        fbiStatus: player.fbi_status,
        clubStatus: clubStatusByPlayerId.get(player.id) ?? null,
        medicalNotes: player.medical_notes,
        otherNotes: player.other_notes,
        imageRights: player.image_rights,
        playerCharterAccepted: player.player_charter_accepted,
        parentCharterAccepted: player.parent_charter_accepted,
        licenseNumber: player.license_number,
        isSalarie: player.is_salarie ?? false,
        isBurned: burnedByPlayerId.get(player.id) ?? false,
        licenseExpiresAt: player.license_expires_at,
        medicalCertificateExpiresAt: player.medical_certificate_expires_at,
        archivedAt: player.archived_at,
        teams: teamsByPlayerId.get(player.id) ?? [],
        coachTeams: player.profile_id
          ? (coachTeamsByProfileId.get(player.profile_id) ?? [])
          : [],
        // Un mineur ne peut jamais afficher le badge Bureau, même s'il
        // partage l'email d'un parent qui, lui, en a un (cas remonté : le
        // fils d'une secrétaire du Bureau, inscrit avec l'email de sa
        // mère, héritait à tort du badge). pending_parent_email ne
        // suffisait pas comme critère : l'import le remplit pour TOUT le
        // monde, adultes compris, depuis la même colonne "email" du
        // fichier — ça excluait aussi la secrétaire de son propre badge.
        // L'âge réel (date de naissance) est un premier signal, mais ne
        // couvre pas un majeur (18-19 ans) partageant encore l'email
        // familial — retour de Cindy du 30/08 : bureauFicheMatchesAccountName
        // compare en plus le nom de CETTE fiche à celui du compte qui
        // porte l'email (via profileNameByEmailLower), pour ne montrer le
        // badge que sur la fiche qui EST réellement le membre du Bureau.
        // Repli sur le comportement d'avant si aucun compte n'existe
        // encore pour cet email, ou si un des deux noms manque (voir la
        // fonction : mieux vaut un badge affiché à tort sur un cas qu'on
        // ne peut pas trancher que d'en retirer un à quelqu'un de légitime).
        bureauRole:
          memberEmail &&
          !isMinor(player.birth_date) &&
          bureauFicheMatchesAccountName(
            player,
            profileNameByEmailLower.get(memberEmail.trim().toLowerCase())
          )
            ? (bureauRoleByEmailLower.get(memberEmail.trim().toLowerCase()) ?? null)
            : null,
        // Même garde que bureauRole juste au-dessus (badge/rôle Bureau
        // réservé à la fiche qui EST réellement le compte, pas à un proche
        // qui partage son email) -- sinon un profil sur-mesure assigné à
        // une secrétaire du Bureau s'affichait à tort sur la fiche de son
        // fils partageant son email.
        accessProfileId:
          memberEmail &&
          !isMinor(player.birth_date) &&
          bureauFicheMatchesAccountName(
            player,
            profileNameByEmailLower.get(memberEmail.trim().toLowerCase())
          )
            ? (accessProfileIdByEmailLower.get(memberEmail.trim().toLowerCase()) ?? null)
            : null,
        pendingCoachTeams: pendingCoachTeamsByPlayerId.get(player.id) ?? [],
        email: memberEmail,
        phone:
          player.registration_phone ??
          (contactProfileId ? phoneByProfileId.get(contactProfileId) : null) ??
          player.mother_phone ??
          player.father_phone,
        hasParent: parentIds.length > 0,
        pendingParentEmail: player.pending_parent_email,
        profileId: player.profile_id,
        // La plus récente parmi trois connexions possibles : compte
        // Supabase Auth classique de CETTE fiche (Parent/Coach/Bureau), code
        // PIN enfant (Espace Enfant), ou compte d'UN des parents reliés —
        // retour de Cindy du 30/08 : un enfant sans compte propre (le cas
        // le plus courant) restait gris en permanence même quand son parent
        // utilisait l'appli chaque semaine (repéré sur Eva MARTIN, dont le
        // père Greg se connecte mais n'a pas de compte joueur à lui).
        // Aucun des trois ne s'exclut pour une même fiche.
        lastLoginAt: [
          player.profile_id ? lastLoginByProfileId.get(player.profile_id) : null,
          player.last_child_login_at,
          ...parentIds.map((pid) => lastLoginByProfileId.get(pid)),
        ]
          .filter((d): d is string => Boolean(d))
          .sort()
          .at(-1) ?? null,
      };
    });

    const rsvpsByEvent = await rsvpsByEventPromise;
    // "Bilan de la saison" (retour de Cindy du 24/09) : à plat plutôt que
    // la Map imbriquée ci-dessus -- même format que coachRsvpStatusByKey,
    // pur reformatage en mémoire d'une donnée déjà chargée, aucune requête
    // de plus.
    rsvpsByEvent.forEach((byPlayer, eventId) => {
      byPlayer.forEach((entry, playerId) => {
        if (entry.status) adminRsvpStatusByKey[`${eventId}:${playerId}`] = entry.status;
      });
    });

    // paid_at desc order from the query above is preserved here (most
    // recent payment first per cotisation), which is what the payment
    // history list in the "Enregistrer un paiement" modal wants to show.
    const cotisationFollowUps = {
      aids: new Map<string, CotisationAid[]>(),
      refunds: new Map<string, CotisationRefund[]>(),
    };
    (cotisationAidsRes.data ?? []).forEach((a) => {
      const list = cotisationFollowUps.aids.get(a.cotisation_id) ?? [];
      list.push(mapAidRow(a));
      cotisationFollowUps.aids.set(a.cotisation_id, list);
    });
    (cotisationRefundsRes.data ?? []).forEach((r) => {
      const list = cotisationFollowUps.refunds.get(r.cotisation_id) ?? [];
      list.push(mapRefundRow(r));
      cotisationFollowUps.refunds.set(r.cotisation_id, list);
    });

    const paymentsByCotisationId = new Map<string, CotisationPayment[]>();
    (cotisationPaymentsRes.data ?? []).forEach((p) => {
      const list = paymentsByCotisationId.get(p.cotisation_id) ?? [];
      list.push({
        id: p.id,
        amount: p.amount,
        mode: p.mode,
        detail: p.detail,
        expectedCashDate: p.expected_cash_date,
        paidAt: p.paid_at,
      });
      paymentsByCotisationId.set(p.cotisation_id, list);
    });

    // Retour de Cindy du 15/09 : remplace l'embed players(...) retiré de
    // la requête cotisations plus haut -- mêmes champs, puisés dans
    // playersRes/teamsByPlayerId déjà chargés pour tout le reste de cette
    // page, jamais une nouvelle requête. mapCotisationRow lui-même ne
    // change pas : il continue de recevoir exactement la même forme
    // (players.team_players[0].teams.category), juste reconstituée en
    // mémoire plutôt qu'imbriquée par Postgres.
    const cotisationPlayerFieldsById = new Map(
      (playersRes.data ?? []).map((p) => [
        p.id,
        {
          first_name: p.first_name,
          last_name: p.last_name,
          category: p.category,
          membership_type: p.membership_type,
          fbi_status: p.fbi_status,
        },
      ])
    );
    adminCotisations = (cotisationsRes.data ?? []).map((c) => {
      const playerFields = cotisationPlayerFieldsById.get(c.player_id);
      const playerTeams = teamsByPlayerId.get(c.player_id) ?? [];
      return mapCotisationRow(
        {
          ...c,
          players: playerFields
            ? {
                ...playerFields,
                team_players: playerTeams.map((t) => ({ teams: { name: t.name, category: t.category } })),
              }
            : null,
        },
        paymentsByCotisationId,
        cotisationFollowUps
      );
    });

    adminCollectes = (collectesRes.data ?? []).map((c) => {
      // Jointure directe (collectes.event_id -> events.id) : un seul objet,
      // pas un tableau, contrairement à resolvePaidInfo plus haut qui lit
      // la relation dans l'autre sens.
      const event = c.events as unknown as {
        start_time: string;
        teams: { category: string | null; name: string | null } | null;
      } | null;
      // null = pas de filtrage possible (pas d'événement lié, ou événement
      // hors de la fenêtre déjà chargée pour rsvpsByEvent -- voir
      // upcomingEventIdSet) : mieux vaut tout montrer que de cacher à tort
      // des participants réels par manque de données RSVP.
      const eventRsvps = c.event_id ? rsvpsByEvent.get(c.event_id) : undefined;
      // LATE ("retard annoncé") compte comme "vient quand même", même
      // convention que partout ailleurs dans l'app (attendance-badges.tsx,
      // coach-organisation.tsx, present/late plus haut dans ce fichier) et
      // que le déclencheur sync_paid_event_cotisation_on_rsvp (base de
      // données) -- oublié une première fois le 20/09, corrigé ici pour
      // rester cohérent des deux côtés.
      const presentPlayerIds = !c.event_id
        ? null
        : eventRsvps
          ? Array.from(eventRsvps.entries())
              .filter(([, r]) => r.status === "PRESENT" || r.status === "LATE")
              .map(([playerId]) => playerId)
          : upcomingEventIdSet.has(c.event_id)
            ? []
            : null;
      return {
        id: c.id,
        name: c.name,
        type: c.type as CollecteType,
        prix: c.prix,
        eventId: c.event_id ?? null,
        eventStartTime: event?.start_time ?? null,
        eventDate: c.event_date ?? null,
        paymentLink: c.payment_link ?? null,
        presentPlayerIds,
        eventTeamCategory: event?.teams?.category ?? event?.teams?.name ?? null,
        groupLabel: c.group_label ?? null,
      };
    });

    adminCategoryTariffs = (categoryTariffsRes.data ?? []).map((t) => ({
      category: t.category,
      prix: t.prix,
    }));

    adminSponsors = (sponsorsRes.data ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      contactName: s.contact_name,
      contactEmail: s.contact_email,
      contactPhone: s.contact_phone,
      renewalDate: s.renewal_date,
      notes: s.notes,
      logoUrl: s.logo_url,
      websiteUrl: s.website_url,
      contractType: s.contract_type,
      sortOrder: s.sort_order,
      offerText: s.offer_text,
    }));

    adminFeaturedHighlights = (featuredHighlightsAdminRes.data ?? []).map((h) => {
      const event = h.events as unknown as { title: string } | null;
      return {
        id: h.id,
        title: h.title,
        imageUrl: h.image_url,
        linkUrl: h.link_url,
        eventId: h.event_id,
        eventTitle: event?.title ?? null,
        endDate: h.end_date,
        sortOrder: h.sort_order,
      };
    });

    adminInventoryItems = (inventoryRes.data ?? []).map((i) => ({
      id: i.id,
      name: i.name,
      quantity: i.quantity,
    }));

    adminAccessProfiles = (
      (accessProfilesRes.data ?? []) as unknown as {
        id: string;
        name: string;
        access_profile_briques: { brique: string }[] | null;
      }[]
    ).map((p) => ({
      id: p.id,
      name: p.name,
      briques: (p.access_profile_briques ?? []).map((b) => b.brique),
    }));

    adminPenalites = (penalitesRes.data ?? []).map((p) => {
      const player = p.players as unknown as {
        first_name: string | null;
        last_name: string | null;
      } | null;
      return {
        id: p.id,
        playerId: p.player_id,
        playerName: [player?.first_name, player?.last_name].filter(Boolean).join(" ") || "Joueur",
        amount: p.amount,
        notes: p.notes,
        penaliteDate: p.penalite_date,
        statut: p.statut,
        paidAt: p.paid_at,
        paymentLink: p.payment_link,
      };
    });

    adminBuvette = (buvetteRes.data ?? []).map((b) => ({
      id: b.id,
      buvetteDate: b.buvette_date,
      cardAmount: b.card_amount,
      cashAmount: b.cash_amount,
      otherAmount: b.other_amount,
      notes: b.notes,
    }));

    const adminPaidParticipantsByCollecteId = await adminPaidParticipantsPromise;
    // "Tout le club" = les joueurs d'équipe ET les fiches sans équipe
    // (dirigeants, coachs qui ne jouent pas). Retour de Cindy du 07/12
    // (Christian, coach U13F) : il répondait "Présent" au Noël de l'UBAC, sa
    // réponse était bien enregistrée, mais ni la carte du Bureau ni l'export
    // Excel ne le montraient -- 5 présents manquaient au total.
    const teamlessRoster: RosterPlayer[] = (playersRes.data ?? [])
      .filter(
        (p) =>
          !(p as { archived_at?: string | null }).archived_at &&
          (teamsByPlayerId.get(p.id) ?? []).length === 0
      )
      .map((p) => ({
        id: p.id,
        first_name: p.first_name,
        last_name: p.last_name,
        position: null,
        nextEventStatus: null,
        birthDate: p.birth_date,
      }));
    // Jamais les joueurs démo dans les présences d'un événement "tout le club"
    // (retour de Cindy du 19/11 : la réponse de test du compte démo
    // apparaissait sur le Noël de l'UBAC).
    const wholeClubRoster: RosterPlayer[] = Array.from(
      new Map(
        [...unionRoster(rosterByTeam), ...teamlessRoster].map((p) => [p.id, p] as const)
      ).values()
    ).filter((p) => !demoPlayerIds.has(p.id));

    adminUpcomingEvents = adminEventsData.map((e) => {
      const team = e.teams as unknown as {
        id: string;
        name: string | null;
        category: string | null;
      } | null;
      // Retour d'audit du 28/08 : un événement ciblant plusieurs équipes
      // précises (target_team_ids) n'a pas de teamId — rosterSize tombait
      // à 0, "pending" affichait 0 et le bandeau "Demander les présences"
      // croyait à tort que tout le monde avait répondu. Effectif = union
      // (dédupliquée) des rosters de toutes les équipes ciblées.
      // Retour de Cindy du 13/09 ("Formation E-marque", Tous les groupes,
      // plus aucun Présent/Absent possible) : le cas encore non couvert par
      // ce même correctif -- teamId ET target_team_ids tous deux null
      // ("Tous les groupes", voir create-event-form.tsx) retombait dans le
      // else final, effectif vide, rsvpCounts à 0/0/0/0 partout. unionRoster
      // reprend TOUT rosterByTeam (le club entier, ici) plutôt qu'un
      // sous-ensemble d'équipes.
      // Réunion Bureau/Coachs d'abord (retour de Cindy du 16/09) : team_id
      // et target_team_ids sont TOUJOURS null pour ces deux cas précis --
      // sans ce garde-fou, elle tomberait dans le else final (unionRoster,
      // effectif = le club entier), pas bureauRoster/coachRoster.
      // restricted_audience distingue les deux (COACHS explicite, sinon
      // Bureau -- couvre aussi les lignes créées avant l'existence de
      // "Coachs seuls", jamais renseignées). Une "Réunion d'équipe" (retour
      // du même jour, même event_type mais team_id/target_team_ids
      // renseignés) doit au contraire suivre exactement le même chemin
      // qu'un entraînement normal -- d'où le `!team && !e.target_team_ids`
      // ci-dessous, jamais event_type seul.
      const eventRoster: RosterPlayer[] =
        e.event_type === "REUNION" && !team && !(e.target_team_ids as string[] | null)
          ? e.restricted_audience === "COACHS"
            ? coachRoster
            : bureauRoster
          : team
            ? (rosterByTeam.get(team.id) ?? [])
            : (e.target_team_ids as string[] | null)
              ? Array.from(
                  new Map<string, RosterPlayer>(
                    (e.target_team_ids as string[])
                      .flatMap((id: string) => rosterByTeam.get(id) ?? [])
                      .map((p: RosterPlayer) => [p.id, p] as const)
                  ).values()
                )
              : wholeClubRoster;
      const paidInfo = resolvePaidInfo(
        attachCotisationsToCollectes(e.collectes, adminPaidParticipantsByCollecteId)
      );
      return {
        id: e.id,
        title: e.title,
        event_type: e.event_type,
        isHome: e.is_home,
        attendanceRequestedAt: e.attendance_requested_at ?? null,
        cancelledAt: e.cancelled_at ?? null,
        cancelledReason: e.cancelled_reason ?? null,
        emarqueCode: e.emarque_code ?? null,
        teamScore: e.team_score ?? null,
        opponentScore: e.opponent_score ?? null,
        location: e.location,
        salle: e.salle,
        awayVenueAddress: e.away_venue_address ?? null,
        start_time: e.start_time,
        end_time: e.end_time,
        impactTime: e.impact_time ?? null,
        ffbbPhase: e.ffbb_phase ?? null,
        seriesId: e.series_id ?? null,
        notes: e.notes,
        isPaid: paidInfo.isPaid,
        collecteId: paidInfo.collecteId,
        paidAmount: paidInfo.paidAmount,
        paymentLink: paidInfo.paymentLink,
        paidParticipants: paidInfo.paidParticipants,
        teamId: team?.id ?? null,
        targetTeamIds: e.target_team_ids ?? null,
        targetProfileIds: e.target_profile_ids ?? null,
        targetProfileNotes: e.target_profile_notes ?? null,
        restrictedAudience: (e.restricted_audience as "BUREAU" | "COACHS" | null) ?? null,
        openToClubHelpers: Boolean(e.open_to_club_helpers),
        askCompanions: Boolean(e.ask_companions),
        teamName: resolveEventTeamName(team, e.target_team_ids ?? null, teamsById),
        rsvpCounts: buildRsvpCounts(rsvpsByEvent, e.id, eventRoster),
        // Retour de Cindy du 30/08 : "qui sera présent" visible partout, pas
        // seulement côté Famille (voir buildPresentPlayers) — même sujet que
        // le bug des présences plus tôt aujourd'hui, cette fois une
        // fonctionnalité jamais reportée sur Bureau/Coach plutôt qu'un bug.
        presentPlayers: buildPresentPlayers(rsvpsByEvent, e.id, eventRoster),
        pendingPlayers: buildPendingPlayers(rsvpsByEvent, e.id, eventRoster),
        // Retour de Cindy du 11/09 ("qui est absent ?") : le Bureau voit
        // tout le club, eventRoster (déjà l'union complète pour un
        // événement multi-équipes) est donc le bon effectif ici sans
        // aucun filtrage supplémentaire -- à la différence de
        // Coach/Famille plus bas.
        absentPlayers: buildAbsentPlayers(rsvpsByEvent, e.id, eventRoster),
        ...(e.ask_companions
          ? (() => {
              const byPlayer = buildCompanionsByPlayer(rsvpsByEvent, e.id, eventRoster);
              // Un parent licencié (ex. Basile LAMOURET, Séniors) répond
              // aussi pour lui-même : sa propre fiche (players.profile_id =
              // son compte) rejoint la famille de ses enfants, pour un seul
              // nombre d'accompagnants compté une fois (retour de Cindy du
              // 19/11).
              const links = [
                ...(parentPlayerRes.data ?? []),
                ...(playersRes.data ?? [])
                  .filter((p) => p.profile_id)
                  .map((p) => ({ parent_id: p.profile_id as string, player_id: p.id })),
              ];
              const present = buildPresentPlayers(rsvpsByEvent, e.id, eventRoster);
              const presentById = new Map(present.map((p) => [p.id, p]));
              const families: CompanionsFamilyLine[] = groupByFamily(
                present.map((p) => p.id),
                links
              )
                .map((ids) => ({
                  names: ids.map((id) => {
                    const p = presentById.get(id);
                    return [formatLastName(p?.lastName ?? null), p?.firstName ? formatFirstName(p.firstName) : ""]
                      .filter(Boolean)
                      .join(" ");
                  }),
                  teams: Array.from(
                    new Set(
                      ids.flatMap((id) => {
                        const teams = teamsByPlayerId.get(id) ?? [];
                        return teams.length > 0
                          ? teams.map((t) => t.name ?? t.category ?? "")
                          : ["Dirigeant / coach"];
                      })
                    )
                  ).filter(Boolean),
                  present: ids.length,
                  companions: Math.max(0, ...ids.map((id) => byPlayer[id] ?? 0)),
                }))
                .sort((a, b) => (a.names[0] ?? "").localeCompare(b.names[0] ?? "", "fr"));
              return {
                companionsByPlayerId: byPlayer,
                // La somme des lignes, pour que le total de l'export tombe
                // toujours juste.
                companionsTotal: families.reduce((sum, f) => sum + f.companions, 0),
                companionsFamilies: families,
              };
            })()
          : {}),
      };
    });

    // Besoins d'organisation de TOUS les événements, passés ou à venir : le
    // panneau vit sur chaque carte du calendrier (mois entier, pas
    // seulement les prochains) — un filtre "à venir" faisait disparaître
    // les besoins d'un événement dès que son horaire était dépassé, même
    // fraîchement créé (retour de Cindy du 2026-08-19 : besoins ajoutés à
    // la création, introuvables juste après).
    adminVolunteerNeedsByEventId = await adminVolunteerNeedsPromise;
    adminMatchOfficialRolesByEventId = await adminMatchOfficialRolesPromise;
    ({
      tallyByPlayerId: adminSeasonVolunteerTallyByPlayerId,
      guestEntries: adminSeasonVolunteerGuestEntries,
    } = await adminSeasonVolunteerTallyPromise);
  }
  })();

  let coachTeamsWithRoster: TeamWithMembers[] = [];
  // Même principe que adminTrombinoscopeByTeamId côté Bureau -- clé =
  // team.id de n'importe quelle équipe du club, valeur = chemin déjà
  // résolu (propre ou hérité de la mère).
  const coachTrombinoscopeByTeamId: Record<string, string | null> = {};
  let coachEvents: AdminUpcomingEvent[] = [];
  let coachRsvpPlayers: { id: string; name: string; teamIds: string[] }[] = [];
  let coachSeasonVolunteerTallyByPlayerId: Record<string, SeasonVolunteerTally> = {};
  let coachSeasonVolunteerGuestEntries: SeasonGuestVolunteer[] = [];
  let coachTeamRoleByTeamId: Record<string, "COACH" | "PLAYER"> = {};
  let coachClubTeams: AdminMemberTeam[] = [];
  let coachInventoryItems: AdminInventoryItem[] = [];
  let coachOrganisationTasks: Record<string, EventTasksState> = {};
  let coachVolunteerNeedsByEventId: Record<string, VolunteerNeed[]> = {};
  let coachMatchOfficialRolesByEventId: Record<string, MatchOfficialAssignment[]> = {};
  // Lecture seule (retour de Cindy du 2026-08-22) : le coach voit les
  // pénalités des joueurs de ses équipes, mais ne peut ni en créer ni en
  // modifier — seul le Bureau saisit une pénalité.
  let coachPenalites: AdminPenalite[] = [];
  // Joueurs ET coachs des équipes réellement COACHÉES uniquement (jamais
  // l'équipe où le coach joue lui-même) — même distinction que
  // coachPenaliteScope plus bas, réutilisée pour le widget anniversaires
  // (retour de Cindy du 30/08, même cause que le calendrier de "Équipe(s)
  // coachée(s))".
  let coachScopedMemberIds = new Set<string>();
  const coachContactPhoneByPlayerId: Record<string, string> = {};
  const coachContactEmailByPlayerId: Record<string, string> = {};
  const coachMemberDetailsByPlayerId: Record<string, MemberDetail> = {};
  const coachRsvpStatusByKey: Record<string, string> = {};
  // Motif d'absence saisi par la famille, affiché sur la carte du coach.
  const coachRsvpReasonByKey: Record<string, string | null> = {};

  const coachPromise = (async () => {
  if (coachDataActive) {
    const coachedTeamIds = coachedTeams.map((t) => t.id);
    // A coach who's also a registered player (players.profile_id linked
    // to their own account) gets their own team on top of the ones they
    // coach — in the calendar, and in the Équipe(s) tab, where it shows
    // up as a separate "Joueur" entry (see coachTeamRoleById below). Plus
    // de getSeasonTaskTallyByTeamIds ici (retour de Cindy du 24/09, refonte
    // "Organisation & Bilan") : le bilan bénévoles a besoin des eventIds de
    // la saison (coachEventIds), pas encore connus à ce stade -- calculé
    // plus bas, une fois coachEventIds résolu.
    // Déjà connues via la détection de rôle (ownTeamMemberships, embed
    // team_players) -- plus besoin d'un aller-retour de plus ici.
    const ownTeamIds = ownTeamMemberships.map((m) => m.team_id);
    const coachCalendarTeamIds = Array.from(
      new Set([...coachedTeamIds, ...ownTeamIds])
    );
    const ownOnlyTeamIds = ownTeamIds.filter((id) => !coachedTeamIds.includes(id));

    // Tableau de bord Coach, lancé dès ici en parallèle du gros lot
    // ci-dessous (voir adminDashboardSummaryPromise) : ne dépend que des
    // équipes coachées et de leurs équipes sœurs, calculées en mémoire à
    // partir du catalogue d'équipes déjà en cache 45s -- même calcul que
    // coachSiblingTeamIds plus bas (même catalogue, mêmes exclusions).
    if (activeTab === "coach") {
      coachDashboardSummaryPromise = getCachedTeams().then((res) => {
        const clubTeams = (res.data ?? []).filter((t) => t.sort_order !== null && !t.is_demo);
        const siblings = Array.from(
          new Set(coachedTeams.flatMap((t) => getSiblingTeamIds(t, clubTeams)))
        ).filter((id) => !coachCalendarTeamIds.includes(id));
        return getSpaceDashboardSummary(
          supabase,
          [...coachedTeamIds, ...siblings],
          "coach",
          [],
          dbLimit,
          false,
          siblings
        );
      });
    }

    // Retour de Cindy du 04/09 ("pourquoi ça bug quand on a plusieurs
    // espaces") : un compte Bureau + Coach (comme Basile après son ajout au
    // Bureau) redemandait team_players/team_coaches/team_pending_coaches/
    // teams à la base ICI, alors que le bloc Bureau (adminPromise) vient de
    // charger exactement ça, sans filtre -- un sur-ensemble garanti. On
    // teste bureauDataLoaded, pas isAdmin tout court : si l'espace Bureau
    // n'est pas l'onglet actif (voir plus haut, "un seul espace calculé à
    // la fois"), adminPromise n'a rien rempli du tout, et lire ses tableaux
    // reviendrait à lire du vide. Quand bureauDataLoaded, on attend
    // adminPromise (déjà bien avancé en parallèle, ou quasi instantané si
    // non-admin -- ce await ne coûte donc rien pour un compte Coach seul)
    // puis on filtre ces données déjà en mémoire au lieu d'un aller-retour
    // réseau. Forme du tableau ({data,error} par entrée) inchangée exprès :
    // tout le code plus bas (logQueryErrors, .data...) n'a rien à savoir de
    // la provenance.
    if (bureauDataLoaded) {
      await adminPromise;
    }

    const [
      teamPlayersRes,
      teamCoachesRes,
      teamPendingCoachesRes,
      eventsRes,
      trainingsRes,
      ownTeamsRes,
      allClubTeamsRes,
      coachInventoryRes,
      coachClubTeamCoachesRes,
      coachClubCoachPlayersRes,
    ] = await runBatched(
      [
        () =>
          bureauDataLoaded
            ? Promise.resolve({
                data: adminTeamPlayersRaw.filter((tp) => coachCalendarTeamIds.includes(tp.team_id)),
                error: null,
              })
            : supabase
                .from("team_players")
                .select("team_id, player_id, position, is_burned")
                .in("team_id", coachCalendarTeamIds),
        () =>
          bureauDataLoaded
            ? Promise.resolve({
                data: adminTeamCoachesRaw.filter((tc) => coachCalendarTeamIds.includes(tc.team_id)),
                error: null,
              })
            : supabase
                .from("team_coaches")
                .select("team_id, coach_id")
                .in("team_id", coachCalendarTeamIds),
        () =>
          bureauDataLoaded
            ? Promise.resolve({
                data: adminTeamPendingCoachesRaw.filter((tpc) =>
                  coachCalendarTeamIds.includes(tpc.team_id)
                ),
                error: null,
              })
            : supabase
                .from("team_pending_coaches")
                .select("team_id, player_id")
                .in("team_id", coachCalendarTeamIds),
        // Retour de Cindy du 30/08 : Basile (coach U13F/U13M1 ET joueur
        // Séniors M) voyait le match de SON équipe jouée apparaître dans
        // le calendrier de "Équipe(s) coachée(s)" — coachCalendarTeamIds
        // mélange équipes coachées et équipe jouée, un choix qui datait du
        // calendrier fusionné d'avant le découpage en 4 onglets du 29/08
        // (voir coachPenaliteScope un peu plus bas : même cause, déjà
        // corrigée une fois pour les pénalités, jamais reportée ici).
        // "Mon équipe" (page.tsx, buildFamilyView) affiche déjà ce match
        // via son propre calcul indépendant (familyEvents) : le montrer
        // aussi ici serait un doublon hors de propos. Scope strictement
        // aux équipes réellement coachées ; coachCalendarTeamIds reste
        // utilisé juste au-dessus pour l'effectif (teamPlayersRes etc.),
        // nécessaire à l'onglet "Équipes" qui liste volontairement
        // l'équipe jouée comme un pill "Joueur" à part.
        // Matchs/événements ponctuels de ces équipes, chargés en entier
        // comme avant -- voir upcomingTrainingsRes (bloc Bureau) pour la
        // raison de ce découpage.
        () =>
          supabase
            .from("events")
            .select(
              EVENTS_SELECT_COLUMNS
            )
            .or(teamOrClubWideOrProfileFilter(coachedTeamIds, user.id))
            .neq("event_type", "TRAINING")
            .gte("start_time", eventsWindowStart)
            .order("start_time", { ascending: true }),
        // Entraînements récurrents de ces équipes, bornés au mois affiché.
        () =>
          supabase
            .from("events")
            .select(
              EVENTS_SELECT_COLUMNS
            )
            .or(teamOrClubWideOrProfileFilter(coachedTeamIds, user.id))
            .eq("event_type", "TRAINING")
            .gte("start_time", trainingsWindowStart)
            .lte("start_time", trainingsWindowEnd)
            .order("start_time", { ascending: true }),
        () =>
          bureauDataLoaded
            ? Promise.resolve({
                data: adminTeamsRaw.filter((t) => ownOnlyTeamIds.includes(t.id)) as CoachedTeam[],
                error: null,
              })
            : ownOnlyTeamIds.length > 0
              ? getCachedTeams().then((res) => ({
                  data: (res.data ?? []).filter((t) => ownOnlyTeamIds.includes(t.id)) as CoachedTeam[],
                  error: res.error,
                }))
              : Promise.resolve({ data: [] as CoachedTeam[], error: null }),
        // Every club team, for the "Changer d'équipe" picker — teams is
        // readable par tout le monde (policy `using (true)`) et déjà mis
        // en cache 45s (voir reference-cache.ts) : plus jamais redemandé
        // à la base directement ici, même quand le Bureau n'a rien chargé.
        () =>
          bureauDataLoaded
            ? Promise.resolve({
                data: adminTeamsRaw
                  .filter((t) => t.sort_order !== null && (!t.is_demo || coachCalendarTeamIds.includes(t.id)))
                  .sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999)),
                error: null,
              })
            : getCachedTeams().then((res) => ({
                // Équipes démo (retour de Cindy du 18/11) : seulement pour le
                // compte qui y est lui-même (le compte démo), jamais ailleurs.
                data: (res.data ?? [])
                  .filter((t) => t.sort_order !== null && (!t.is_demo || coachCalendarTeamIds.includes(t.id)))
                  .sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999)),
                error: res.error,
              })),
        // Retour de Cindy du 16/10 ("Inventaire") : même table que le bloc
        // Bureau juste au-dessus (club entier, jamais filtrée) -- réutilise
        // adminInventoryItems (déjà dans la bonne forme, aucune conversion
        // snake_case/camelCase ici) quand le Bureau l'a déjà chargée, même
        // principe que allClubTeamsRes juste au-dessus.
        () =>
          bureauDataLoaded
            ? Promise.resolve({ data: adminInventoryItems, error: null })
            : supabase.from("inventory_items").select("id, name, quantity").order("name"),
        // Retour de Cindy du 16/09 ("les coachs ne peuvent pas donner leur
        // présence ?" -- en fait ils pouvaient déjà, seul le DÉCOMPTE
        // affiché depuis l'espace Coach pouvait être sous-évalué pour une
        // "Réunion Coachs") : reprennent les deux anciens no-op
        // (coachBenevolesRes/coachEventBenevoleInvitesRes, plus aucun code
        // ne les consommait -- voir git history) plutôt que d'agrandir ce
        // tableau, donc aucun décalage des positions ci-dessus. team_coaches
        // SANS filtre par équipe (contrairement à teamCoachesRes juste
        // au-dessus) : il faut TOUS les coachs du club, pas seulement ceux
        // des équipes de CE coach, pour un décompte juste sur un événement
        // qui n'a justement aucune équipe. Repli sur adminTeamCoachesRaw
        // (déjà chargé, sans filtre) quand bureauDataLoaded, comme le reste
        // de ce bloc.
        () =>
          bureauDataLoaded
            ? Promise.resolve({ data: adminTeamCoachesRaw, error: null })
            : supabase.from("team_coaches").select("team_id, coach_id"),
        // Fiche joueur de CHAQUE coach du club (via profile_id), pas
        // seulement ceux de ce coach -- même raison que ci-dessus. Filtré
        // sur profile_id non nul plutôt que par une liste de coachIds
        // (qu'on ne connaît qu'après la résolution de CE MÊME lot) : reste
        // un aller simple, borné au nombre de comptes réellement liés dans
        // tout le club (quelques dizaines), jamais tout l'effectif.
        () =>
          supabase
            .from("players")
            .select("id, profile_id, first_name, last_name, birth_date")
            .not("profile_id", "is", null),
      ],
      // dbLimit partagé (voir lib/batch.ts / le bloc Bureau plus haut).
      dbLimit
    );

    logQueryErrors("Coach", {
      teamPlayersRes,
      teamCoachesRes,
      teamPendingCoachesRes,
      eventsRes,
      trainingsRes,
      ownTeamsRes,
      allClubTeamsRes,
      coachInventoryRes,
      coachClubTeamCoachesRes,
      coachClubCoachPlayersRes,
    });

    // Retour de Cindy du 30/09 ("équipes sœurs", U13M-1↔U13M-2...) --
    // corrigé le 30/09 après coup (retour de Cindy, "chargement trop long") :
    // calculé ICI, une fois allClubTeamsRes déjà résolu par le lot ci-dessus
    // (jamais une requête séparée avant le lot, qui bloquait tout le reste
    // en série derrière elle). getSiblingTeamIds tourne en mémoire, aucun
    // coût réseau.
    // Audit du 30/09 : exclusion sur coachCalendarTeamIds (coachées + jouées
    // par ce coach), pas seulement coachedTeamIds -- sinon un coach qui
    // JOUE aussi dans l'équipe sœur (cas Basile) la verrait réintroduite en
    // double, une fois via ownTeamIds/coachCalendarTeamIds (gestion
    // complète) et une fois ici via cette liste (consultation seule).
    const siblingTeamIds = Array.from(
      new Set(coachedTeams.flatMap((t) => getSiblingTeamIds(t, allClubTeamsRes.data ?? [])))
    ).filter((id) => !coachCalendarTeamIds.includes(id));
    const siblingTeamIdSet = new Set(siblingTeamIds);
    // Matchs officiels ET amicaux des équipes sœurs (jamais les
    // entraînements), même fenêtre que le reste -- consultation seule (voir
    // readOnlyExternal plus bas). Une seule requête de plus, SEULEMENT si ce
    // coach a réellement une équipe sœur (cas rare) -- jamais pour tout le
    // monde comme avant ce correctif.
    // Audit du 30/09 : passe désormais par le Semaphore partagé dbLimit
    // (via runBatched), comme toute autre requête de ce fichier -- une
    // requête isolée hors plafond était exactement la classe de bug de
    // l'incident sync-ffbb du 20/09 (voir CLAUDE.md §6), même si une seule
    // requête ici ne suffit pas à elle seule à saturer le pool.
    const [siblingMatchesRes] =
      siblingTeamIds.length > 0
        ? await runBatched(
            [
              () =>
                supabase
                  .from("events")
                  .select(
                    EVENTS_SELECT_COLUMNS
                  )
                  .in("team_id", siblingTeamIds)
                  .in("event_type", ["MATCH", "FRIENDLY"])
                  .gte("start_time", eventsWindowStart)
                  .order("start_time", { ascending: true }),
            ],
            dbLimit
          )
        : [{ data: [] as typeof eventsRes.data, error: null }];
    logQueryErrors("Coach (équipes sœurs)", { siblingMatchesRes });

    // Matchs/événements ponctuels (eventsRes) + entraînements du mois
    // affiché (trainingsRes) -- même principe que le bloc Bureau plus haut.
    const coachEventsData = [
      ...(eventsRes.data ?? []),
      ...(trainingsRes.data ?? []),
      ...(siblingMatchesRes.data ?? []),
    ].sort((a, b) => a.start_time.localeCompare(b.start_time));

    // Coached teams first, then the ones they only play in — each keeps
    // the club's canonical order within its own group.
    const coachTeamRoleById: Record<string, "COACH" | "PLAYER"> = {};
    coachedTeams.forEach((t) => {
      coachTeamRoleById[t.id] = "COACH";
    });
    const ownOnlyTeams = ((ownTeamsRes.data ?? []) as CoachedTeam[]).sort(
      (a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999)
    );
    ownOnlyTeams.forEach((t) => {
      coachTeamRoleById[t.id] = "PLAYER";
    });
    const coachAllTeams = [...coachedTeams, ...ownOnlyTeams];
    coachTeamRoleByTeamId = coachTeamRoleById;
    coachClubTeams = (allClubTeamsRes.data ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
    }));
    coachInventoryItems = (coachInventoryRes.data ?? []) as AdminInventoryItem[];

    const pendingCoachPlayerIds = Array.from(
      new Set((teamPendingCoachesRes.data ?? []).map((r) => r.player_id))
    );
    // A pending co-coach's player row might not itself be on any coached
    // team's roster, so it wouldn't already be covered by playerIds below —
    // fetch both in one go.
    const playerIds = Array.from(
      new Set([
        ...(teamPlayersRes.data ?? []).map((r) => r.player_id),
        ...pendingCoachPlayerIds,
      ])
    );
    const coachIds = Array.from(
      new Set((teamCoachesRes.data ?? []).map((r) => r.coach_id))
    );

    const playerColumns =
      "id, profile_id, first_name, last_name, birth_date, category, sex, registration_email, registration_phone, address, postal_code, city, secondary_email, mother_phone, father_phone, other_phones, secondary_address, license_type, membership_type, fbi_status, medical_notes, other_notes, image_rights, player_charter_accepted, parent_charter_accepted, license_number, license_expires_at, medical_certificate_expires_at, archived_at, pending_parent_email, is_salarie";

    // Retour de Cindy du 2026-08-23 : "les connexions qui sont lentes,
    // surtout celle de Basile" (coach de plusieurs équipes ET joueur —
    // exactement le profil qui traverse toutes les branches ci-dessous).
    // Cinq groupes de requêtes plus bas (coachNextEventRsvpPromise,
    // allMembershipsPromise, rsvpsByEvent/coachRsvpRows/coachPenalite,
    // coachOrganisationTasks, coachVolunteerNeedsByEventId) ne dépendaient
    // en réalité QUE de teamPlayersRes/eventsRes (déjà résolus juste
    // au-dessus) mais étaient lancées après coup, à la queue leu leu,
    // ajoutant plusieurs aller-retours réseau strictement séquentiels en
    // plus de ceux réellement nécessaires. Elles démarrent maintenant ici
    // (sans attendre) pour tourner EN MÊME TEMPS que le Promise.all
    // players/profiles/parent_player/coachFiches juste en dessous, plutôt
    // qu'après lui — seul leur `await`, plus bas, à l'endroit où le
    // résultat sert réellement, reste à sa place.
    const coachEventIds = coachEventsData.map((e) => e.id);
    const coachNextEventIdByTeamId = findNextEventIdByTeamId(coachEventsData);
    const coachNextEventIds = Array.from(coachNextEventIdByTeamId.values());
    // Retour de Cindy du 2026-08-22 : Basile (coach ET joueur Séniors 1)
    // voyait sa propre pénalité apparaître sous "Pénalités de l'équipe" —
    // teamPlayersRes est scopée à coachCalendarTeamIds (équipes coachées
    // ET équipe jouée, voir plus haut, pensé pour le calendrier fusionné),
    // ce qui mélangeait l'effectif de son équipe JOUÉE dans ce filtre.
    // "Pénalités de l'équipe" doit rester strictement scopée aux équipes
    // réellement COACHÉES (sa propre pénalité comme joueur reste visible
    // via "Mes pénalités" juste au-dessus, filtrée sur ownPlayerId).
    const coachPenaliteScope = Array.from(
      new Set(
        (teamPlayersRes.data ?? [])
          .filter((tp) => coachedTeamIds.includes(tp.team_id))
          .map((tp) => tp.player_id)
      )
    );
    // Même filtre, étendu aux coachs/coachs en attente d'une équipe
    // coachée (pas seulement les joueurs) : sert au widget anniversaires
    // plus bas, qui doit lui aussi ignorer l'équipe jouée par le coach.
    coachScopedMemberIds = new Set([
      ...coachPenaliteScope,
      ...(teamCoachesRes.data ?? [])
        .filter((tc) => coachedTeamIds.includes(tc.team_id))
        .map((tc) => tc.coach_id),
      ...(teamPendingCoachesRes.data ?? [])
        .filter((tpc) => coachedTeamIds.includes(tpc.team_id))
        .map((tpc) => tpc.player_id),
    ]);
    // Mêmes id que coachEvents.map(e => e.id)/le filtre "à venir" plus bas
    // (start_time/id ne changent pas entre la ligne brute et la version
    // enrichie) — inutile d'attendre l'enrichissement pour les calculer.
    const upcomingCoachEventIds = coachEventsData
      .filter((e) => new Date(e.start_time).getTime() >= Date.now())
      .map((e) => e.id);

    // Retour de Cindy du 20/09 (panne de connexions) : ces 4 promesses
    // (coachNextEventRsvpPromise/allMembershipsPromise/coachRsvpRowsPromise/
    // coachPenalitePromise) étaient des requêtes brutes hors Semaphore(9)
    // partagé -- acquire/release manuels puisque chacune est réutilisée
    // plus loin, jamais un simple élément de groupe.
    const withDbLimit = <T,>(fn: () => PromiseLike<T>): Promise<T> =>
      (async () => {
        const release = await dbLimit.acquire();
        try {
          return await fn();
        } finally {
          release();
        }
      })();
    const coachNextEventRsvpPromise =
      coachNextEventIds.length > 0
        ? withDbLimit(() =>
            supabase
              .from("rsvps")
              .select("player_id, status, event_id")
              .in("event_id", coachNextEventIds)
          )
        : Promise.resolve({
            data: [] as { player_id: string; status: string; event_id: string }[],
            error: null,
          });
    // EVERY team each of these players belongs to, not just the coach's own
    // — that's what tells a player of the team apart from one lent by
    // another group, and it drives the roster's "Retirer" vs "Affecter"
    // action. Readable thanks to the "coach select all teams of own
    // players" policy.
    const allMembershipsPromise =
      playerIds.length > 0
        ? withDbLimit(() =>
            supabase
              .from("team_players")
              .select("team_id, player_id, is_burned")
              .in("player_id", playerIds)
          )
        : Promise.resolve({
            data: [] as { team_id: string; player_id: string; is_burned: boolean }[],
            error: null,
          });
    const rsvpsByEventPromise = fetchRsvpsByEvent(supabase, coachEventIds, dbLimit);
    // Découpé en tranches (retour de Cindy du 30/11) : une seule requête
    // sur tous les événements de la saison des équipes coachées approchait
    // déjà le plafond de 1000 lignes de Supabase (714 réponses pour le
    // coach le plus chargé ce jour) -- au-delà, des présences auraient
    // disparu sans erreur, comme côté Bureau. Voir chunkedQuery.
    const coachRsvpRowsPromise =
      coachEventIds.length > 0
        ? chunkedQuery(
            coachEventIds,
            150,
            (chunk) =>
              supabase
                .from("rsvps")
                .select("event_id, player_id, status, reason")
                .in("event_id", chunk),
            dbLimit
          ).then(({ data, errors }) => ({ data, error: errors[0] ?? null }))
        : Promise.resolve({
            data: [] as {
              event_id: string;
              player_id: string;
              status: string;
              reason: string | null;
            }[],
            error: null,
          });
    const coachPenalitePromise =
      coachPenaliteScope.length > 0
        ? withDbLimit(() =>
            supabase
              .from("penalites")
              .select(
                "id, player_id, amount, notes, penalite_date, statut, paid_at, payment_link, players(first_name, last_name)"
              )
              .in("player_id", coachPenaliteScope)
          )
        : Promise.resolve({ data: [] as unknown[], error: null });
    // Les rôles (maillots/goûter) de TOUS les événements à venir, pas
    // seulement du prochain match : l'onglet "Planning & Rôles" les liste
    // date par date.
    const coachOrganisationTasksExtraPromise = clubDirectoryPromise.then(({ nameByPlayerId }) =>
      getEventTasksByEventId(supabase, upcomingCoachEventIds, dbLimit, nameByPlayerId)
    );
    // "Bilan de la saison" -> onglet Bénévoles (retour de Cindy du 24/09,
    // refonte "Organisation & Bilan") : sur TOUS les événements de la
    // saison de l'équipe (coachEventIds, pas seulement à venir), même
    // raison que coachVolunteerNeedsPromise juste en dessous. Pas de repli
    // "bureauDataLoaded" ici : le résultat de getSeasonVolunteerTallyByEventIds
    // est déjà agrégé PAR JOUEUR, pas par événement -- impossible d'en
    // extraire un sous-ensemble club-wide sans requête, contrairement aux
    // deux Object.fromEntries ci-dessous qui piochent par eventId.
    const coachSeasonVolunteerTallyPromise = getSeasonVolunteerTallyByEventIds(
      supabase,
      coachEventIds,
      dbLimit
    );
    // Besoins d'organisation de TOUS les événements de l'équipe, pas
    // seulement ceux à venir — même raison que côté Bureau juste plus haut.
    // Retour de Cindy du 16/09 (dédoublonnage Bureau<->Coach, compte
    // cumulant les deux comme Basile) : quand bureauDataLoaded,
    // coachEventIds est un sous-ensemble garanti de upcomingEventIds (même
    // fenêtre temporelle que le Bureau -- eventsWindowStart/
    // trainingsWindowStart/End partagés -- jamais filtrée par équipe côté
    // Bureau) : adminVolunteerNeedsByEventId (déjà résolu juste au-dessus)
    // couvre donc déjà tous ces événements, sans requête supplémentaire.
    const coachVolunteerNeedsPromise = bureauDataLoaded
      ? Promise.resolve(
          Object.fromEntries(
            coachEventIds.map((id) => [id, adminVolunteerNeedsByEventId[id] ?? []])
          )
        )
      : clubDirectoryPromise.then(({ nameByPlayerId, nameByBenevoleId }) =>
          getVolunteerNeedsByEventId(supabase, coachEventIds, dbLimit, nameByPlayerId, nameByBenevoleId)
        );
    // "Organisation match à domicile" (retour de Cindy du 17/09) : même
    // dédoublonnage Bureau<->Coach que coachVolunteerNeedsPromise ci-dessus.
    const coachMatchOfficialRolesPromise = bureauDataLoaded
      ? Promise.resolve(
          Object.fromEntries(
            coachEventIds.map((id) => [id, adminMatchOfficialRolesByEventId[id] ?? []])
          )
        )
      : clubDirectoryPromise.then(({ nameByPlayerId }) =>
          getMatchOfficialRolesByEventId(supabase, coachEventIds, dbLimit, nameByPlayerId)
        );
    // Retour de Cindy du 15/09 ("côté Bureau c'est pareil") : voir
    // fetchPaidParticipantsByCollecteId plus haut.
    const coachPaidParticipantsPromise = fetchPaidParticipantsByCollecteId(
      supabase,
      collecteIdsFromEvents(coachEventsData),
      dbLimit
    );

    const [playersRes, coachProfilesRes, parentPlayerRes, coachFichesRes] =
      await runBatched(
        [
          () =>
            playerIds.length > 0
              ? supabase.from("players").select(playerColumns).in("id", playerIds)
              : Promise.resolve({ data: [] as Person[], error: null }),
          () =>
            coachIds.length > 0
              ? supabase
                  .from("profiles")
                  .select("id, first_name, last_name, phone, email")
                  .in("id", coachIds)
              : Promise.resolve({ data: [] as Person[], error: null }),
          () =>
            playerIds.length > 0
              ? supabase
                  .from("parent_player")
                  .select("parent_id, player_id")
                  .in("player_id", playerIds)
              : Promise.resolve({
                  data: [] as { parent_id: string; player_id: string }[],
                  error: null,
                }),
          // A coach row comes from profiles, not players, so it carries no
          // contact nor birth date on its own. Their member fiche is the one
          // whose profile_id points at their account — same record the Bureau
          // shows in Membres.
          () =>
            coachIds.length > 0
              ? supabase.from("players").select(playerColumns).in("profile_id", coachIds)
              : Promise.resolve({ data: [] as Person[], error: null }),
        ],
        // dbLimit partagé (voir lib/batch.ts / le bloc Bureau plus haut).
        dbLimit
      );

    logQueryErrors("Coach (fiches)", {
      playersRes,
      coachProfilesRes,
      parentPlayerRes,
      coachFichesRes,
    });

    const playersById = new Map(
      (playersRes.data ?? []).map((p) => [
        p.id,
        p as Person & { birth_date: string | null },
      ])
    );
    const coachProfilesById = new Map(
      (coachProfilesRes.data ?? []).map((p) => [p.id, p as Person])
    );
    // Coordonnées du compte du coach, indexées sur son id de compte —
    // c'est la clé qu'utilise sa ligne dans le tableau d'équipe.
    (
      (coachProfilesRes.data ?? []) as unknown as {
        id: string;
        phone: string | null;
        email: string | null;
      }[]
    ).forEach((p) => {
      if (p.phone) coachContactPhoneByPlayerId[p.id] = p.phone;
      if (p.email) coachContactEmailByPlayerId[p.id] = p.email;
    });
    // Retour de Cindy du 05/10 ("dans équipe je ne vois toujours pas la
    // flamme") : même bug/correctif que côté Bureau (voir son commentaire
    // équivalent, cas réel Raphaël LAMOURET inscrit à la fois sur l'équipe
    // mère "U13M" et sa déclinaison "U13M-1") -- is_burned agrégé sur
    // TOUTES les lignes team_players du joueur (allMembershipsPromise,
    // déjà lancée en parallèle plus haut, portée club entière plutôt que
    // seulement coachCalendarTeamIds), pas seulement celle de l'équipe
    // affichée ici. Awaited ici (plus tôt que son usage plus bas pour
    // coachTeamRefsByPlayerId) pour que rosterByTeam puisse déjà s'en
    // servir -- aucune requête de plus, juste réordonné.
    const allMembershipsRes = await allMembershipsPromise;
    logQueryErrors("Coach (effectifs)", { allMembershipsRes });
    const allMembershipsData = allMembershipsRes.data;
    const coachBurnedByPlayerId = new Map<string, boolean>();
    (allMembershipsData ?? []).forEach((tp) => {
      if (tp.is_burned) coachBurnedByPlayerId.set(tp.player_id, true);
    });

    const rosterByTeam = new Map<string, RosterPlayer[]>();
    (teamPlayersRes.data ?? []).forEach((tp) => {
      const player = playersById.get(tp.player_id);
      if (!player) return;
      const list = rosterByTeam.get(tp.team_id) ?? [];
      list.push({
        id: player.id,
        first_name: player.first_name,
        last_name: player.last_name,
        position: tp.position,
        nextEventStatus: null,
        birthDate: player.birth_date,
        isBurned: coachBurnedByPlayerId.get(tp.player_id) ?? false,
      });
      rosterByTeam.set(tp.team_id, list);
    });

    // Retour de Cindy du 30/09 ("U18M seulement... tout devient géré à
    // deux") : les 22 joueurs U18M sont TOUS inscrits sur l'équipe MÈRE
    // "U18M" (vérifié en base), jamais sur U18M-1/U18M-2 -- sans cet alias,
    // "Qui sera là"/présents-absents resterait vide sur un match U18M-1/
    // U18M-2 même une fois ce coach réellement coach des trois (voir la
    // note dans team_coaches -- team-manager.tsx/member-detail-modal.tsx
    // affectent désormais automatiquement les trois ensemble). Alias en
    // mémoire seulement, aucune requête de plus (rosterByTeam déjà chargé
    // ci-dessus).
    const u18mFamilyTeams = coachAllTeams.filter((t) =>
      isSharedRsvpTeamGroup(t.name ?? t.category ?? "")
    );
    if (u18mFamilyTeams.length > 1) {
      const u18mUnionRoster = Array.from(
        new Map<string, RosterPlayer>(
          u18mFamilyTeams
            .flatMap((t) => rosterByTeam.get(t.id) ?? [])
            .map((p) => [p.id, p] as const)
        ).values()
      );
      u18mFamilyTeams.forEach((t) => rosterByTeam.set(t.id, u18mUnionRoster));
    }

    // Same "next event per team" presence badge as the Bureau's roster.
    // (coachNextEventIdByTeamId/coachNextEventIds calculés plus haut, la
    // requête elle-même déjà lancée en parallèle — voir
    // coachNextEventRsvpPromise.)
    const coachNextEventRsvpRes = await coachNextEventRsvpPromise;
    logQueryErrors("Coach (prochain événement)", { coachNextEventRsvpRes });
    const coachNextEventRsvpRows = coachNextEventRsvpRes.data;
    // Voir le commentaire équivalent côté Bureau plus haut : clé par
    // (event_id, player_id), pas juste player_id, pour ne pas confondre
    // les statuts d'un joueur inscrit dans deux équipes coachées.
    const coachNextEventStatusByKey = new Map(
      (coachNextEventRsvpRows ?? []).map((r) => [`${r.event_id}:${r.player_id}`, r.status])
    );
    rosterByTeam.forEach((list, teamId) => {
      const nextEventId = coachNextEventIdByTeamId.get(teamId);
      list.forEach((p) => {
        p.nextEventStatus = nextEventId
          ? (coachNextEventStatusByKey.get(`${nextEventId}:${p.id}`) ?? null)
          : null;
      });
    });

    const coachesByTeam = new Map<string, Person[]>();
    (teamCoachesRes.data ?? []).forEach((tc) => {
      const coach = coachProfilesById.get(tc.coach_id);
      if (!coach) return;
      const list = coachesByTeam.get(tc.team_id) ?? [];
      list.push(coach);
      coachesByTeam.set(tc.team_id, list);
    });

    const pendingCoachesByTeam = new Map<string, Person[]>();
    (teamPendingCoachesRes.data ?? []).forEach((tpc) => {
      const player = playersById.get(tpc.player_id);
      if (!player) return;
      const list = pendingCoachesByTeam.get(tpc.team_id) ?? [];
      list.push(player);
      pendingCoachesByTeam.set(tpc.team_id, list);
    });

    // Retour de Cindy du 05/10 ("trombinoscope, un par équipe mère") :
    // résolu sur le catalogue CLUB ENTIER (allClubTeamsRes.data), pas
    // seulement coachAllTeams -- un coach de U13M-1 doit pouvoir lire le
    // trombinoscope de "U13M" même s'il ne la coache pas lui-même, voir
    // la policy de lecture large (is_coach_anywhere) côté Storage.
    const coachTrombinoscopePathByOwnerId = new Map(
      (allClubTeamsRes.data ?? []).map((t) => [
        t.id,
        (t as { trombinoscope_path?: string | null }).trombinoscope_path ?? null,
      ])
    );
    (allClubTeamsRes.data ?? []).forEach((t) => {
      const ownerId = getTrombinoscopeTeamId(t, allClubTeamsRes.data ?? []);
      coachTrombinoscopeByTeamId[t.id] = coachTrombinoscopePathByOwnerId.get(ownerId) ?? null;
    });

    coachTeamsWithRoster = coachAllTeams.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      ffbb_url: t.ffbb_url,
      ffbb_url_phase2: t.ffbb_url_phase2 ?? null,
      players: rosterByTeam.get(t.id) ?? [],
      coaches: coachesByTeam.get(t.id) ?? [],
      pendingCoaches: pendingCoachesByTeam.get(t.id) ?? [],
      pendingCoachNames: t.pending_coach_names,
    }));

    // EVERY team each of these players belongs to, not just the coach's own
    // — that's what tells a player of the team apart from one lent by
    // another group, et pilote le "Retirer" vs "Affecter" du tableau
    // (allMembershipsData/coachBurnedByPlayerId déjà calculés plus haut).
    const clubTeamById = new Map(coachClubTeams.map((t) => [t.id, t]));

    const coachTeamRefsByPlayerId = new Map<string, AdminMemberTeam[]>();
    (allMembershipsData ?? []).forEach((tp) => {
      const team =
        clubTeamById.get(tp.team_id) ?? coachAllTeams.find((t) => t.id === tp.team_id);
      if (!team) return;
      const list = coachTeamRefsByPlayerId.get(tp.player_id) ?? [];
      list.push({ id: team.id, name: team.name, category: team.category });
      coachTeamRefsByPlayerId.set(tp.player_id, list);
    });

    // Coaches have no read access to cotisations (financial/payment data
    // stays Bureau-only), so clubStatus is always null in this view.
    // Les fiches des coachs sont traitées dans la même passe, puis
    // indexées AUSSI sous l'id de leur compte : c'est cette clé-là que le
    // tableau d'équipe utilise pour une ligne Coach.
    [...(playersRes.data ?? []), ...(coachFichesRes.data ?? [])].forEach((row) => {
      const player = row as {
        id: string;
        profile_id: string | null;
        first_name: string | null;
        last_name: string | null;
        birth_date: string | null;
        category: string | null;
        sex: string | null;
        registration_email: string | null;
        registration_phone: string | null;
        address: string | null;
        postal_code: string | null;
        city: string | null;
        secondary_email: string | null;
        mother_phone: string | null;
        father_phone: string | null;
        other_phones: string | null;
        secondary_address: string | null;
        license_type: string | null;
        membership_type: string | null;
        fbi_status: string | null;
        medical_notes: string | null;
        other_notes: string | null;
        image_rights: string | null;
        player_charter_accepted: string | null;
        parent_charter_accepted: string | null;
        license_number: string | null;
        license_expires_at: string | null;
        medical_certificate_expires_at: string | null;
        archived_at: string | null;
        pending_parent_email: string | null;
        is_salarie: boolean | null;
      };
      coachMemberDetailsByPlayerId[player.id] = {
        id: player.id,
        firstName: player.first_name,
        lastName: player.last_name,
        birthDate: player.birth_date,
        category: player.category,
        sex: player.sex,
        registrationEmail: player.registration_email,
        registrationPhone: player.registration_phone,
        address: player.address,
        postalCode: player.postal_code,
        city: player.city,
        secondaryEmail: player.secondary_email,
        motherPhone: player.mother_phone,
        fatherPhone: player.father_phone,
        otherPhones: player.other_phones,
        secondaryAddress: player.secondary_address,
        licenseType: player.license_type,
        membershipType: player.membership_type,
        fbiStatus: player.fbi_status,
        clubStatus: null,
        medicalNotes: player.medical_notes,
        otherNotes: player.other_notes,
        imageRights: player.image_rights,
        playerCharterAccepted: player.player_charter_accepted,
        parentCharterAccepted: player.parent_charter_accepted,
        licenseNumber: player.license_number,
        isSalarie: player.is_salarie ?? false,
        isBurned: coachBurnedByPlayerId.get(player.id) ?? false,
        licenseExpiresAt: player.license_expires_at,
        medicalCertificateExpiresAt: player.medical_certificate_expires_at,
        teams: coachTeamRefsByPlayerId.get(player.id) ?? [],
        archivedAt: player.archived_at,
        pendingParentEmail: player.pending_parent_email,
      };
      // Deuxième clé pour une fiche de coach : le tableau d'équipe
      // identifie une ligne Coach par l'id de son compte, pas par celui de
      // sa fiche joueur.
      if (player.profile_id) {
        coachMemberDetailsByPlayerId[player.profile_id] =
          coachMemberDetailsByPlayerId[player.id];
      }
    });

    const parentIds = Array.from(
      new Set((parentPlayerRes.data ?? []).map((r) => r.parent_id))
    );
    const parentProfilesRes =
      parentIds.length > 0
        ? await withDbLimit(() =>
            supabase.from("profiles").select("id, phone, email").in("id", parentIds)
          )
        : { data: [] as { id: string; phone: string | null; email: string | null }[], error: null };
    logQueryErrors("Coach (contacts parents)", { parentProfilesRes });
    const parentProfiles = parentProfilesRes.data;
    const phoneByParentId = new Map(
      (parentProfiles ?? []).map((p) => [p.id, p.phone])
    );
    const emailByParentId = new Map(
      (parentProfiles ?? []).map((p) => [p.id, p.email])
    );
    (parentPlayerRes.data ?? []).forEach((pp) => {
      const phone = phoneByParentId.get(pp.parent_id);
      if (phone) coachContactPhoneByPlayerId[pp.player_id] = phone;
      const email = emailByParentId.get(pp.parent_id);
      if (email) coachContactEmailByPlayerId[pp.player_id] = email;
    });

    // Aucune ne dépend de l'autre — et déjà lancées en parallèle plus haut
    // (voir rsvpsByEventPromise/coachRsvpRowsPromise/coachPenalitePromise),
    // ne reste ici qu'à en récupérer le résultat.
    const [rsvpsByEvent, coachRsvpRowsRes, coachPenaliteRes] = await Promise.all([
      rsvpsByEventPromise,
      coachRsvpRowsPromise,
      coachPenalitePromise,
    ]);
    logQueryErrors("Coach (rsvps/pénalités)", { coachRsvpRowsRes, coachPenaliteRes });
    coachPenalites = (
      (coachPenaliteRes.data ?? []) as unknown as {
        id: string;
        player_id: string;
        amount: number;
        notes: string | null;
        penalite_date: string | null;
        statut: string | null;
        paid_at: string | null;
        payment_link: string | null;
        players: { first_name: string | null; last_name: string | null } | null;
      }[]
    ).map((p) => ({
      id: p.id,
      playerId: p.player_id,
      playerName:
        [p.players?.first_name, p.players?.last_name].filter(Boolean).join(" ") || "Joueur",
      amount: p.amount,
      notes: p.notes,
      penaliteDate: p.penalite_date,
      statut: p.statut,
      paidAt: p.paid_at,
      paymentLink: p.payment_link,
    }));
    const coachRsvpRows = coachRsvpRowsRes.data;
    (coachRsvpRows ?? []).forEach((r) => {
      coachRsvpStatusByKey[`${r.event_id}:${r.player_id}`] = r.status;
      coachRsvpReasonByKey[`${r.event_id}:${r.player_id}`] = r.reason ?? null;
    });

    const coachRosterPlayerIds = Array.from(
      new Set((teamPlayersRes.data ?? []).map((tp) => tp.player_id))
    );
    coachRsvpPlayers = coachRosterPlayerIds
      .map((playerId) => {
        const player = playersById.get(playerId);
        if (!player) return null;
        return {
          id: playerId,
          name: formatPersonName(player.first_name, player.last_name, "Joueur"),
          // Retour de Cindy du 30/09 ("U18M seulement... tous les joueurs
          // peuvent se mettre présent/absent") : élargi à la sœur U18M --
          // sans ça, un joueur U18M-2 n'aurait jamais respondingPlayers
          // (calendar-view.tsx) sur un match U18M-1, et inversement.
          teamIds: widenTeamIdsForSharedRsvpGroups(
            (coachTeamRefsByPlayerId.get(playerId) ?? []).map((t) => t.id),
            coachClubTeams
          ),
        };
      })
      .filter((p): p is { id: string; name: string; teamIds: string[] } => Boolean(p));

    // Retour de Cindy du 30/09 ("Christian Devillers ne peut pas cliquer
    // présent/absent pour Octobre Rose") : coachRsvpPlayers ne vient que du
    // roster des équipes COACHÉES (teamPlayersRes ci-dessus) -- un coach
    // dont la propre fiche joueur n'est elle-même sur AUCUNE équipe (cas de
    // Christian, catégorie "z.Sénior" sans team_players) n'y apparaît donc
    // jamais, même sur un événement "tout le club" (isClubWideEvent,
    // calendar-view.tsx) où rsvpVisiblePlayers ne filtre respondingPlayers
    // que sur selfPlayerId=ownPlayerId : sans sa propre fiche dans ce
    // tableau, le filtre ne trouve jamais personne. ownOnlyTeamIds/
    // ownTeamIds (plus haut) couvre déjà le cas d'un coach qui JOUE aussi
    // dans une équipe (sa fiche vient alors du roster normalement) -- ce
    // correctif couvre le cas restant, sa fiche ajoutée directement, teamIds
    // vide s'il n'est sur aucune équipe (isClubWideEvent reste le seul cas
    // où elle compte alors, exactement le comportement voulu).
    if (ownPlayerId && !coachRsvpPlayers.some((p) => p.id === ownPlayerId) && ownPlayerRow) {
      coachRsvpPlayers.push({
        id: ownPlayerId,
        name: formatPersonName(ownPlayerRow.first_name, ownPlayerRow.last_name, "Joueur"),
        teamIds: ownTeamIds,
      });
    }

    // Retour de Cindy du 16/09 ("Coachs seuls") : même principe que
    // coachRoster côté Bureau (page.tsx, bloc admin), mais construit ici à
    // partir de coachClubTeamCoachesRes/coachClubCoachPlayersRes (portée
    // club entier, jamais limitée aux équipes de CE coach -- voir leur
    // commentaire plus haut) pour que le décompte présent/absent d'une
    // "Réunion Coachs" reste juste même consulté depuis l'espace Coach.
    const coachClubPlayerByProfileId = new Map(
      (coachClubCoachPlayersRes.data ?? [])
        .filter((p) => p.profile_id)
        .map((p) => [p.profile_id as string, p])
    );
    const coachClubRoster: RosterPlayer[] = Array.from(
      new Set((coachClubTeamCoachesRes.data ?? []).map((tc) => tc.coach_id))
    )
      .map((coachId) => coachClubPlayerByProfileId.get(coachId))
      .filter((player): player is NonNullable<typeof player> => Boolean(player))
      .map((player) => ({
        id: player.id,
        first_name: player.first_name,
        last_name: player.last_name,
        position: null,
        nextEventStatus: null,
        birthDate: player.birth_date,
      }));

    const coachPaidParticipantsByCollecteId = await coachPaidParticipantsPromise;
    coachEvents = coachEventsData.map((e) => {
      const team = e.teams as unknown as {
        id: string;
        name: string | null;
        category: string | null;
      } | null;
      // Même correctif que le bloc Bureau ci-dessus (retour d'audit du
      // 28/08) : effectif = union dédupliquée des rosters des équipes
      // ciblées pour un événement multi-équipes (teamId null).
      // Retour de Cindy du 13/09 : même extension que le bloc Bureau --
      // teamId ET target_team_ids tous deux null ("Tous les groupes")
      // reprend maintenant TOUT rosterByTeam (ici : les seules équipes que
      // ce coach coache, ce Map n'en contient pas d'autres) plutôt qu'un
      // effectif vide.
      const eventRoster: RosterPlayer[] =
        e.event_type === "REUNION" && !team && !(e.target_team_ids as string[] | null)
          ? e.restricted_audience === "COACHS"
            ? coachClubRoster
            : unionRoster(rosterByTeam)
          : team
            ? (rosterByTeam.get(team.id) ?? [])
            : (e.target_team_ids as string[] | null)
              ? Array.from(
                  new Map<string, RosterPlayer>(
                    (e.target_team_ids as string[])
                      .flatMap((id: string) => rosterByTeam.get(id) ?? [])
                      .map((p: RosterPlayer) => [p.id, p] as const)
                  ).values()
                )
              : unionRoster(rosterByTeam);
      // Retour de Cindy du 11/09 ("qui est absent ?") : eventRoster
      // ci-dessus reste l'union COMPLÈTE (toutes les équipes ciblées, même
      // celles que ce coach ne coache pas) -- bon pour rsvpCounts (un
      // comptage n'expose aucune identité), mais pas pour une liste de
      // noms. ownTeamRoster restreint aux seules équipes qu'il coache
      // réellement, pour presentPlayers/absentPlayers plus bas -- un
      // tournoi ciblant sa propre équipe ET une autre ne doit jamais lui
      // montrer les noms des joueurs de l'autre équipe.
      // Set local (pas le coachedTeamIds ambiant, un tableau ici) : évite
      // toute ambiguïté avec le coachedTeamIds de plus haut dans ce
      // fichier.
      const ownTeamIdSet = new Set(coachedTeamIds);
      const ownTeamIds = team
        ? ownTeamIdSet.has(team.id)
          ? [team.id]
          : []
        : ((e.target_team_ids as string[] | null) ?? []).filter((id) => ownTeamIdSet.has(id));
      const ownTeamRoster: RosterPlayer[] = Array.from(
        new Map<string, RosterPlayer>(
          ownTeamIds.flatMap((id) => rosterByTeam.get(id) ?? []).map((p) => [p.id, p] as const)
        ).values()
      );
      const paidInfo = resolvePaidInfo(
        attachCotisationsToCollectes(e.collectes, coachPaidParticipantsByCollecteId)
      );
      return {
        id: e.id,
        title: e.title,
        event_type: e.event_type,
        isHome: e.is_home,
        attendanceRequestedAt: e.attendance_requested_at ?? null,
        cancelledAt: e.cancelled_at ?? null,
        cancelledReason: e.cancelled_reason ?? null,
        emarqueCode: e.emarque_code ?? null,
        teamScore: e.team_score ?? null,
        opponentScore: e.opponent_score ?? null,
        location: e.location,
        salle: e.salle,
        awayVenueAddress: e.away_venue_address ?? null,
        start_time: e.start_time,
        end_time: e.end_time,
        impactTime: e.impact_time ?? null,
        ffbbPhase: e.ffbb_phase ?? null,
        seriesId: e.series_id ?? null,
        notes: e.notes,
        isPaid: paidInfo.isPaid,
        collecteId: paidInfo.collecteId,
        paidAmount: paidInfo.paidAmount,
        paymentLink: paidInfo.paymentLink,
        paidParticipants: paidInfo.paidParticipants,
        teamId: team?.id ?? null,
        targetTeamIds: e.target_team_ids ?? null,
        targetProfileIds: e.target_profile_ids ?? null,
        targetProfileNotes: e.target_profile_notes ?? null,
        restrictedAudience: (e.restricted_audience as "BUREAU" | "COACHS" | null) ?? null,
        openToClubHelpers: Boolean(e.open_to_club_helpers),
        askCompanions: Boolean(e.ask_companions),
        teamName: resolveEventTeamName(team, e.target_team_ids ?? null, clubTeamById),
        rsvpCounts: buildRsvpCounts(rsvpsByEvent, e.id, eventRoster),
        // Retour de Cindy du 30/08 : "qui sera présent" visible partout,
        // pas seulement côté Famille — voir buildPresentPlayers/bloc Bureau.
        // ownTeamRoster (pas eventRoster) depuis le 11/09 : voir son
        // commentaire plus haut.
        presentPlayers: buildPresentPlayers(rsvpsByEvent, e.id, ownTeamRoster),
        pendingPlayers: buildPendingPlayers(rsvpsByEvent, e.id, ownTeamRoster),
        absentPlayers: buildAbsentPlayers(rsvpsByEvent, e.id, ownTeamRoster),
        ...(e.ask_companions
          ? (() => {
              // Sa propre fiche et celles de ses enfants (même famille), y
              // compris sur un événement "tout le club" sans effectif
              // d'équipe -- retour de Cindy du 19/11.
              const familyRoster = playerRows.map((p) => ({ id: p.id, first_name: p.first_name, last_name: p.last_name }));
              const present = buildPresentPlayers(rsvpsByEvent, e.id, ownTeamRoster);
              const familyPresent = buildPresentPlayers(rsvpsByEvent, e.id, familyRoster).filter(
                (p) => !present.some((x) => x.id === p.id)
              );
              return {
                presentPlayers: [...present, ...familyPresent],
                companionsByPlayerId: buildCompanionsByPlayer(rsvpsByEvent, e.id, [...ownTeamRoster, ...familyRoster]),
                companionsFamilyIds: familyRoster.map((p) => p.id),
              };
            })()
          : {}),
        // Retour de Cindy du 30/09 ("équipes sœurs") : un match de
        // siblingMatchesRes ci-dessus (team.id dans siblingTeamIdSet) reste
        // strictement consultable -- même marqueur déjà utilisé par
        // toggleClubMatches() (calendar-view.tsx) pour masquer bouton
        // Présent/Absent et bloc Organisation sur un événement "juste pour
        // regarder".
        readOnlyExternal: Boolean(team && siblingTeamIdSet.has(team.id)),
        // Retour de Cindy du 30/09 ("besoins d'organisation ouverts entre
        // équipes sœurs") : même condition que readOnlyExternal ci-dessus --
        // toute la lecture seule vient d'ici, jamais du toggle "Matchs
        // officiels du club" (purement client, calendar-view.tsx).
        volunteeringOpen: Boolean(team && siblingTeamIdSet.has(team.id)),
      };
    });

    // Les rôles (maillots/goûter) de TOUS les événements à venir (requête
    // déjà lancée en parallèle plus haut — voir
    // coachOrganisationTasksExtraPromise/coachVolunteerNeedsPromise).
    // eventTasksByEventId (zone prioritaire) n'est fusionné qu'après le
    // "await Promise.all(...)" plus bas — voir priorityZonePromise — pour
    // que ce bloc n'ait pas à l'attendre pendant son propre calcul.
    coachOrganisationTasks = await coachOrganisationTasksExtraPromise;
    // Besoins d'organisation de TOUS les événements de l'équipe, pas
    // seulement ceux à venir — même raison que côté Bureau juste plus haut.
    coachVolunteerNeedsByEventId = await coachVolunteerNeedsPromise;
    coachMatchOfficialRolesByEventId = await coachMatchOfficialRolesPromise;
    ({
      tallyByPlayerId: coachSeasonVolunteerTallyByPlayerId,
      guestEntries: coachSeasonVolunteerGuestEntries,
    } = await coachSeasonVolunteerTallyPromise);
  }
  })();

  // Parent/joueur: un seul calendrier lecture-seule + RSVP, tous enfants confondus.
  let familyEvents: AdminUpcomingEvent[] = [];
  // Retour de Cindy du 30/09 ("équipes sœurs") : catalogue complet du club,
  // transmis à FamilyView (buildFamilyView, plus bas) pour qu'elle puisse
  // résoudre nom/catégorie des équipes sœurs sur ses propres pastilles.
  let familyAllClubTeams: AdminMemberTeam[] = [];
  let familyOrganisationTasks: Record<string, EventTasksState> = {};
  let familyVolunteerNeedsByEventId: Record<string, VolunteerNeed[]> = {};
  let familyMatchOfficialRolesByEventId: Record<string, MatchOfficialAssignment[]> = {};
  let familyRsvpPlayers: {
    id: string;
    name: string;
    teamIds: string[];
    avatarUrl: string | null;
    // Retour de Cindy du 29/08 : sépare "Mon équipe" (ce booléen) de "Mes
    // enfants" — les deux onglets se filtrent chacun sur ce champ plutôt
    // que de fusionner les deux identités sous un même sélecteur de
    // pastilles ambigu ("Ma famille" mélangeait sa propre fiche et ses
    // enfants).
    isSelf: boolean;
  }[] = [];
  const familyRsvpStatusByKey: Record<string, string> = {};
  const familyBirthdayMembers: BirthdaySource[] = [];
  const familyTeamCards: FamilyTeamCardData[] = [];
  let familyCotisations: AdminCotisation[] = [];
  // "Mes pénalités" (retour de Cindy du 2026-08-22) : toutes celles de tous
  // les enfants de la famille, comme familyCotisations juste au-dessus.
  let familyPenalites: AdminPenalite[] = [];

  const familyPromise = (async () => {
  if (familyDataActive) {
    // Équipes de chaque fiche : requête unique partagée (playerTeamIdsPromise).
    const teamIdsByPlayer = await playerTeamIdsPromise;
    const playerTeamIdsList = players.map((p) => teamIdsByPlayer.get(p.id) ?? []);
    familyRsvpPlayers = players.map((p, i) => ({
      id: p.id,
      // Prénom réel plutôt que "Toi" (retour de Cindy du 2026-08-24,
      // "renommer l'onglet 'toi' qui le concerne par mon prénom") : la
      // pastille "Enfant" se lit d'un coup d'œil comme les autres,
      // Raphaël/Léonie, plutôt que de faire l'exception.
      name: p.name,
      teamIds: playerTeamIdsList[i],
      avatarUrl: p.avatarUrl,
      isSelf: p.isSelf,
    }));

    const allTeamIds = Array.from(new Set(playerTeamIdsList.flat()));
    // Levée plus haut qu'avant (ne dépend que de `players`, déjà connu) :
    // sert désormais aussi de garde pour la requête cotisations ci-dessous.
    const familyPlayerIds = players.map((p) => p.id);
    // Hissé hors du bloc teamsQueryResults ci-dessous (au lieu d'y être
    // déclaré en `const`) : la liste des présents par événement, plus bas,
    // a besoin de l'effectif complet de chaque équipe pour savoir à qui
    // rattacher un statut RSVP — pas seulement au moment où on construit
    // les cartes "Mon Équipe".
    const rosterByTeamId = new Map<
      string,
      (Person & { birthDate: string | null; isBurned: boolean })[]
    >();
    // Hissé hors du bloc teamsQueryResults comme rosterByTeamId ci-dessus :
    // familyEvents (plus bas, hors de ce bloc) en a besoin pour nommer un
    // événement club réservé à quelques équipes (target_team_ids) — sinon
    // limité aux seules équipes des enfants, mais c'est déjà tout ce que
    // cette page charge pour cette famille (voir resolveEventTeamName).
    const teamsById = new Map<
      string,
      {
        id: string;
        name: string | null;
        category: string | null;
        ffbb_url: string | null;
        sort_order: number | null;
        pending_coach_names: string | null;
      }
    >();

    // Ces trois groupes de requêtes ne dépendent que de allTeamIds /
    // familyPlayerIds, déjà connus ci-dessus — jamais les uns des autres —
    // donc partis ensemble plutôt qu'à la queue leu leu.
    const [
      teamsQueryResults,
      eventsRes,
      trainingsRes,
      familyAllClubTeamsRes,
      familyCotisationRes,
      familyPenaliteRes,
      cotisationPlayerFieldsRes,
      cotisationPlayerTeamsRes,
      // Retour de Cindy du 20/09 (panne de connexions) : les 6 requêtes
      // brutes ci-dessous (événements, cotisations, pénalités, joueurs,
      // équipes) échappaient au Semaphore(9) partagé -- Promise.all brut
      // remplacé par runBatched(dbLimit), chaque élément passé en thunk.
    ] = await runBatched(
      [
      () =>
      allTeamIds.length > 0
        ? runBatched(
            [
              // Mis en cache 45s (voir reference-cache.ts) : mêmes équipes
              // que partout ailleurs dans le club, filtrées en mémoire
              // plutôt que redemandées à la base à chaque onglet Famille.
              () =>
                getCachedTeams().then((res) => ({
                  data: (res.data ?? []).filter((t) => allTeamIds.includes(t.id)),
                  error: res.error,
                })),
              // Retour d'audit du 28/08 : un embed direct sur players()
              // ouvrait, via la policy RLS "parent select teammates of own
              // child teams", toute la fiche du coéquipier (notes
              // médicales, adresse, téléphones des parents) à qui
              // interrogeait l'API directement — la RLS filtre des lignes,
              // jamais des colonnes. Ce embed passe maintenant par
              // family_teammate_roster, une vue qui n'expose que les
              // colonnes déjà utilisées ici (id/prénom/nom/naissance/
              // catégorie), même principe que teammate_names ailleurs
              // dans ce fichier. La policy RLS d'origine a été supprimée
              // (voir 20261029000000_family_teammate_roster_view.sql).
              async () => {
                // is_burned ajouté (retour de Cindy du 30/09, "sa flamme ne
                // s'affiche pas") : vit sur team_players (déjà lu ici pour
                // le lien team_id/player_id), jamais besoin de toucher la
                // vue restreinte family_teammate_roster -- même principe
                // que team-card.tsx côté Bureau/Coach.
                const linksRes = await supabase
                  .from("team_players")
                  .select("team_id, player_id, is_burned")
                  .in("team_id", allTeamIds);
                const uniquePlayerIds = Array.from(
                  new Set((linksRes.data ?? []).map((r) => r.player_id))
                );
                const rosterRes =
                  uniquePlayerIds.length > 0
                    ? await supabase
                        .from("family_teammate_roster")
                        .select("id, first_name, last_name, birth_date, category")
                        .in("id", uniquePlayerIds)
                    : { data: [] as {
                        id: string;
                        first_name: string | null;
                        last_name: string | null;
                        birth_date: string | null;
                        category: string | null;
                      }[], error: null };
                logQueryErrors("Famille (roster coéquipiers)", { linksRes, rosterRes });
                const rosterById = new Map(
                  (rosterRes.data ?? []).map((p) => [p.id, p])
                );
                // Retour de Cindy du 05/10 ("dans équipe je ne vois toujours
                // pas la flamme") : même correctif que team-card.tsx côté
                // Bureau/Coach (voir son commentaire, cas Raphaël LAMOURET
                // inscrit à la fois sur l'équipe mère et sa déclinaison) --
                // is_burned agrégé sur TOUTES les lignes du joueur plutôt
                // que la seule ligne de l'équipe affichée ici.
                const burnedByPlayerId = new Map<string, boolean>();
                (linksRes.data ?? []).forEach((r) => {
                  if (r.is_burned) burnedByPlayerId.set(r.player_id, true);
                });
                return {
                  data: (linksRes.data ?? [])
                    .map((r) => ({
                      team_id: r.team_id,
                      players: rosterById.get(r.player_id) ?? null,
                      isBurned: burnedByPlayerId.get(r.player_id) ?? false,
                    }))
                    // Une fiche que family_teammate_roster ne renvoie pas
                    // (cas normalement impossible ici, tous ces joueurs
                    // sont bien coéquipiers d'un enfant du foyer) ne doit
                    // pas produire une ligne fantôme sans nom.
                    .filter((r) => r.players !== null),
                };
              },
              // Retour de Cindy du 30/08 : le téléphone/e-mail d'un coach
              // renseignés dans sa fiche Membre par le Bureau
              // (registration_phone/email) n'apparaissaient jamais ici s'il
              // ne s'était pas connecté lui-même pour remplir son propre
              // compte — l'embed profiles(phone, email) ci-dessous ne lit
              // que le compte de connexion. Complété par family_coach_
              // contact (même priorité que contactsFor dans team-card.tsx
              // côté Bureau/Coach : fiche Membre d'abord, compte de
              // connexion en repli) — vue dédiée plutôt qu'un embed direct
              // sur players, même principe que family_teammate_roster.
              async () => {
                const teamCoachesRes = await supabase
                  .from("team_coaches")
                  .select("team_id, profiles(id, first_name, last_name, phone, email)")
                  .in("team_id", allTeamIds);
                const coachProfileIds = Array.from(
                  new Set(
                    (teamCoachesRes.data ?? [])
                      .map(
                        (r) =>
                          (
                            r.profiles as unknown as { id: string } | null
                          )?.id
                      )
                      .filter((id): id is string => Boolean(id))
                  )
                );
                const contactRes =
                  coachProfileIds.length > 0
                    ? await supabase
                        .from("family_coach_contact")
                        .select("profile_id, phone, email")
                        .in("profile_id", coachProfileIds)
                    : {
                        data: [] as {
                          profile_id: string;
                          phone: string | null;
                          email: string | null;
                        }[],
                        error: null,
                      };
                logQueryErrors("Famille (contact coach)", { teamCoachesRes, contactRes });
                const contactByProfileId = new Map(
                  (contactRes.data ?? []).map((c) => [c.profile_id, c])
                );
                return {
                  data: (teamCoachesRes.data ?? []).map((r) => {
                    const p = r.profiles as unknown as {
                      id: string;
                      first_name: string | null;
                      last_name: string | null;
                      phone: string | null;
                      email: string | null;
                    } | null;
                    if (!p) return r;
                    const contact = contactByProfileId.get(p.id);
                    return {
                      ...r,
                      profiles: {
                        ...p,
                        phone: contact?.phone ?? p.phone,
                        email: contact?.email ?? p.email,
                      },
                    };
                  }),
                };
              },
              // Même correctif que team_coaches juste au-dessus, pour un
              // coach nommé sur sa fiche Membre mais pas encore connecté
              // (team_pending_coaches) : côté Bureau (team-card.tsx), son
              // téléphone/e-mail vient directement de sa fiche Membre (il
              // n'a pas de compte, donc pas d'autre source) — ici, aucune
              // colonne phone/email n'était même demandée, donc "—" garanti
              // pour tout coach dans ce cas (Farid BAHRI, Jean BOUYER-
              // POINOT, retour de Cindy du 30/08).
              async () => {
                const teamPendingCoachesRes = await supabase
                  .from("team_pending_coaches")
                  .select("team_id, players(id, first_name, last_name)")
                  .in("team_id", allTeamIds);
                const pendingCoachPlayerIds = Array.from(
                  new Set(
                    (teamPendingCoachesRes.data ?? [])
                      .map(
                        (r) =>
                          (r.players as unknown as { id: string } | null)?.id
                      )
                      .filter((id): id is string => Boolean(id))
                  )
                );
                const contactRes =
                  pendingCoachPlayerIds.length > 0
                    ? await supabase
                        .from("family_pending_coach_contact")
                        .select("player_id, phone, email")
                        .in("player_id", pendingCoachPlayerIds)
                    : {
                        data: [] as {
                          player_id: string;
                          phone: string | null;
                          email: string | null;
                        }[],
                        error: null,
                      };
                logQueryErrors("Famille (contact coach en attente)", {
                  teamPendingCoachesRes,
                  contactRes,
                });
                const contactByPlayerId = new Map(
                  (contactRes.data ?? []).map((c) => [c.player_id, c])
                );
                return {
                  data: (teamPendingCoachesRes.data ?? []).map((r) => {
                    const p = r.players as unknown as {
                      id: string;
                      first_name: string | null;
                      last_name: string | null;
                    } | null;
                    if (!p) return r;
                    const contact = contactByPlayerId.get(p.id);
                    return {
                      ...r,
                      players: {
                        ...p,
                        phone: contact?.phone ?? null,
                        email: contact?.email ?? null,
                      },
                    };
                  }),
                };
              },
            ],
            // dbLimit partagé (voir lib/batch.ts / le bloc Bureau plus haut).
            dbLimit
          )
        : null,
      // Matchs/événements ponctuels, chargés en entier comme avant — voir
      // upcomingTrainingsRes (bloc Bureau) pour la raison de ce découpage.
      () =>
      supabase
        .from("events")
        .select(
          EVENTS_SELECT_COLUMNS
        )
        .or(teamOrClubWideOrProfileFilter(allTeamIds, user.id))
        .neq("event_type", "TRAINING")
        .gte("start_time", eventsWindowStart)
        .order("start_time", { ascending: true }),
      // Entraînements récurrents de ces équipes, bornés au mois affiché.
      () =>
      supabase
        .from("events")
        .select(
          EVENTS_SELECT_COLUMNS
        )
        .or(teamOrClubWideOrProfileFilter(allTeamIds, user.id))
        .eq("event_type", "TRAINING")
        .gte("start_time", trainingsWindowStart)
        .lte("start_time", trainingsWindowEnd)
        .order("start_time", { ascending: true }),
      // Retour de Cindy du 30/09 ("équipes sœurs") -- corrigé le 30/09 après
      // coup (retour de Cindy, "chargement trop long") : catalogue complet
      // du club (pas filtré à allTeamIds, contrairement à teamsQueryResults
      // ci-dessus) pour repérer les déclinaisons sœurs -- parti ICI, en
      // parallèle avec le reste du lot, jamais en série avant lui comme la
      // première version de ce correctif. getCachedTeams() : même source
      // déjà utilisée par teamsQueryResults, cache partagé 45s.
      () => getCachedTeams(),
      // Filtre explicite par player_id plutôt que de compter sur la seule
      // RLS : Cindy elle-même est Bureau ET parente, et la policy admin sur
      // cotisations laisserait passer TOUTES les lignes du club pour son
      // compte si cette requête-ci ne filtrait pas elle-même.
      () =>
      familyPlayerIds.length > 0
        ? supabase
            .from("cotisations")
            .select(
              // Retour de Cindy du 15/09 ("ultra long à charger") : même
              // correctif que le bloc Bureau plus haut -- l'embed
              // players(...team_players(teams(...))) forçait Postgres à
              // réévaluer toute la chaîne RLS pour chaque ligne (10,7s
              // mesurées en base pour 132 lignes côté Bureau). Ici la
              // portée est déjà réduite à familyPlayerIds, mais le même
              // coût par ligne s'applique -- joueurs/équipes récupérés à
              // part ci-dessous (cotisationPlayerFieldsRes/
              // cotisationPlayerTeamsRes), jamais réévalués via un embed
              // imbriqué.
              "id, saison, prix, remise, paiement, statut, mode_paiement, player_id, guest_name, collecte_id, created_at, added_manually, verifiee_le, collectes(id, name, type)"
            )
            .in("player_id", familyPlayerIds)
            .order("saison", { ascending: false })
        : null,
      // Même garde-fou que la requête cotisations juste au-dessus (Cindy
      // Bureau + parente) : filtre explicite plutôt que la seule RLS.
      () =>
      familyPlayerIds.length > 0
        ? supabase
            .from("penalites")
            .select(
              "id, player_id, amount, notes, penalite_date, statut, paid_at, payment_link, players(first_name, last_name)"
            )
            .in("player_id", familyPlayerIds)
            .order("penalite_date", { ascending: false })
        : null,
      // Champs joueur pour reconstituer ce que l'embed retiré ci-dessus
      // fournissait -- requête plate, jamais imbriquée, donc jamais
      // réévaluée par ligne de cotisations.
      () =>
      familyPlayerIds.length > 0
        ? supabase
            .from("players")
            .select("id, first_name, last_name, category, membership_type, fbi_status")
            .in("id", familyPlayerIds)
        : null,
      // Catégorie de l'équipe réellement affectée (même raison que
      // realCategory dans mapCotisationRow) -- table teams elle-même sans
      // RLS coûteuse (policy "select all teams"), donc un embed direct ici
      // reste bon marché, contrairement à l'ancien embed sur players.
      () =>
      familyPlayerIds.length > 0
        ? supabase
            .from("team_players")
            .select("player_id, teams(name, category)")
            .in("player_id", familyPlayerIds)
        : null,
      ],
      dbLimit
    );

    logQueryErrors("Famille", {
      eventsRes,
      trainingsRes,
      familyAllClubTeamsRes,
      familyCotisationRes,
      familyPenaliteRes,
    });

    // Équipes démo (retour de Cindy du 18/11) : visibles seulement d'une
    // famille dont un enfant y est (le compte démo), jamais des autres.
    familyAllClubTeams = (familyAllClubTeamsRes.data ?? []).filter(
      (t) => !t.is_demo || allTeamIds.includes(t.id)
    );
    // Retour de Cindy du 30/09 ("équipes sœurs") : calculé ICI, une fois
    // familyAllClubTeamsRes déjà résolu par le lot ci-dessus (en mémoire,
    // aucun coût réseau) -- jamais avant le lot comme la première version
    // de ce correctif.
    const familySiblingTeamIds = Array.from(
      new Set(
        familyAllClubTeams
          .filter((t) => allTeamIds.includes(t.id))
          .flatMap((t) => getSiblingTeamIds(t, familyAllClubTeams))
      )
    ).filter((id) => !allTeamIds.includes(id));
    // Retour de Cindy du 30/09 ("pour les U18M seulement... tous les
    // joueurs peuvent se mettre présent/absent"), corrigé le même jour
    // après vérification en base : les 22 joueurs U18M sont TOUS inscrits
    // sur l'équipe MÈRE "U18M" (rang 0) -- U18M-1/U18M-2 n'ont aucun
    // effectif propre, seulement des matchs FFBB. getSiblingTeamIds (rang>0
    // à rang>0 seulement) ne détecte donc JAMAIS cette relation ici,
    // contrairement à U13M-1↔U13M-2 où les joueurs sont directement sur les
    // déclinaisons -- d'où widenTeamIdsForSharedRsvpGroups (mère incluse),
    // calculé séparément de familySiblingTeamIds ci-dessus plutôt qu'un
    // sous-ensemble de celui-ci.
    const familySharedRsvpTeamIds = Array.from(
      new Set(widenTeamIdsForSharedRsvpGroups(allTeamIds, familyAllClubTeams))
    ).filter((id) => !allTeamIds.includes(id));
    if (familySharedRsvpTeamIds.length > 0) {
      familyRsvpPlayers = familyRsvpPlayers.map((p) => ({
        ...p,
        teamIds: widenTeamIdsForSharedRsvpGroups(p.teamIds, familyAllClubTeams),
      }));
    }
    // Ids des matchs à charger en plus (lecture seule ET U18M partagé
    // confondus) -- la distinction readOnlyExternal se fait plus bas, sur
    // familySiblingTeamIdSet, qui EXCLUT familySharedRsvpTeamIds.
    const familyExtraMatchTeamIds = Array.from(
      new Set([...familySiblingTeamIds, ...familySharedRsvpTeamIds])
    );
    // Une seule requête de plus, SEULEMENT si cette famille a réellement une
    // équipe sœur (cas rare) -- jamais pour tout le monde.
    // Audit du 30/09 : Semaphore partagé dbLimit (via runBatched), même
    // discipline que Coach ci-dessus (voir son commentaire).
    const [familySiblingMatchesRes] =
      familyExtraMatchTeamIds.length > 0
        ? await runBatched(
            [
              () =>
                supabase
                  .from("events")
                  .select(
                    EVENTS_SELECT_COLUMNS
                  )
                  .in("team_id", familyExtraMatchTeamIds)
                  .in("event_type", ["MATCH", "FRIENDLY"])
                  .gte("start_time", eventsWindowStart)
                  .order("start_time", { ascending: true }),
            ],
            dbLimit
          )
        : [{ data: [] as typeof eventsRes.data, error: null }];
    logQueryErrors("Famille (équipes sœurs)", { familySiblingMatchesRes });

    familyPenalites = (
      (familyPenaliteRes?.data ?? []) as unknown as {
        id: string;
        player_id: string;
        amount: number;
        notes: string | null;
        penalite_date: string | null;
        statut: string | null;
        paid_at: string | null;
        payment_link: string | null;
        players: { first_name: string | null; last_name: string | null } | null;
      }[]
    ).map((p) => ({
      id: p.id,
      playerId: p.player_id,
      playerName:
        [p.players?.first_name, p.players?.last_name].filter(Boolean).join(" ") || "Joueur",
      amount: p.amount,
      notes: p.notes,
      penaliteDate: p.penalite_date,
      statut: p.statut,
      paidAt: p.paid_at,
      paymentLink: p.payment_link,
    }));

    if (teamsQueryResults) {
      const [teamsRes, teammateRowsRes, teamCoachesRes, teamPendingCoachesRes] =
        teamsQueryResults;

      logQueryErrors("Famille (équipes)", { teamsRes });

      (teamsRes.data ?? []).forEach((t) => teamsById.set(t.id, t));
      const seenTeammateIds = new Set<string>();
      // Un même joueur peut apparaître dans plusieurs lignes (une par
      // équipe) : accumulé à part plutôt que de ne garder que la première
      // équipe croisée, pour que le filtrage par enfant sélectionné
      // (family-view.tsx) sache qu'un joueur d'une équipe donnée reste
      // rattaché à TOUTES ses équipes, pas juste la première rencontrée.
      const teamIdsByPlayerId = new Map<string, string[]>();
      (teammateRowsRes.data ?? []).forEach((row) => {
        const p = row.players as unknown as {
          id: string;
          first_name: string | null;
          last_name: string | null;
          birth_date: string | null;
          category: string | null;
        } | null;
        if (!p) return;
        const list = rosterByTeamId.get(row.team_id) ?? [];
        list.push({
          id: p.id,
          first_name: p.first_name,
          last_name: p.last_name,
          birthDate: p.birth_date,
          isBurned: row.isBurned,
        });
        rosterByTeamId.set(row.team_id, list);

        const teamIdsForPlayer = teamIdsByPlayerId.get(p.id) ?? [];
        teamIdsForPlayer.push(row.team_id);
        teamIdsByPlayerId.set(p.id, teamIdsForPlayer);

        if (seenTeammateIds.has(p.id)) return;
        seenTeammateIds.add(p.id);
        // category : teamsById (team_players -> teams, déjà rempli plus
        // haut) plutôt que p.category, même correctif que
        // adminBirthdayMembers/coachBirthdayMembers plus bas (retour de
        // Cindy du 24/09) -- p.category reste le champ figé à l'import.
        const rowTeam = teamsById.get(row.team_id);
        familyBirthdayMembers.push({
          id: p.id,
          firstName: p.first_name,
          lastName: p.last_name,
          birthDate: p.birth_date,
          category: rowTeam?.category ?? rowTeam?.name ?? p.category,
          teamIds: [],
        });
      });
      // teamIdsByPlayerId n'est complète qu'une fois TOUTES les lignes
      // parcourues (une deuxième équipe peut apparaître après la première
      // poussée dans familyBirthdayMembers) — renseigné dans une passe à
      // part plutôt qu'en cours de boucle.
      familyBirthdayMembers.forEach((m) => {
        m.teamIds = teamIdsByPlayerId.get(m.id) ?? [];
      });

      // Retour de Cindy du 30/09 ("U18M seulement") : les 22 joueurs U18M
      // sont TOUS inscrits sur l'équipe MÈRE "U18M" (vérifié en base) --
      // sans cet alias, "Qui sera là" resterait vide sur un match U18M-1/
      // U18M-2 pour une famille dont l'enfant est simplement sur "U18M".
      // N'alias que les ids réellement présents dans rosterByTeamId (la
      // mère, déjà chargée ci-dessus) vers ceux qui ne le sont pas encore
      // (U18M-1/U18M-2) -- aucune requête de plus.
      const familyU18mFamilyTeamIds = familyAllClubTeams
        .filter((t) => isSharedRsvpTeamGroup(t.name ?? t.category ?? ""))
        .map((t) => t.id);
      if (familyU18mFamilyTeamIds.length > 1) {
        const familyU18mRoster = familyU18mFamilyTeamIds.flatMap(
          (id) => rosterByTeamId.get(id) ?? []
        );
        if (familyU18mRoster.length > 0) {
          familyU18mFamilyTeamIds.forEach((id) => {
            if (!rosterByTeamId.has(id)) rosterByTeamId.set(id, familyU18mRoster);
          });
        }
      }

      const coachesByTeamId = new Map<
        string,
        (Person & { phone: string | null; email: string | null })[]
      >();
      (teamCoachesRes.data ?? []).forEach((row) => {
        const p = row.profiles as unknown as
          | (Person & { phone: string | null; email: string | null })
          | null;
        if (!p) return;
        const list = coachesByTeamId.get(row.team_id) ?? [];
        list.push(p);
        coachesByTeamId.set(row.team_id, list);
      });

      // Same named-but-not-yet-linked coaches shown elsewhere (Membres
      // table's amber badge, Équipes tab) — surfaced here too so a parent
      // sees who's coaching even before that coach has signed up for a
      // real account.
      const pendingCoachesByTeamId = new Map<
        string,
        (Person & { phone: string | null; email: string | null })[]
      >();
      (teamPendingCoachesRes.data ?? []).forEach((row) => {
        const p = row.players as unknown as
          | (Person & { phone: string | null; email: string | null })
          | null;
        if (!p) return;
        const list = pendingCoachesByTeamId.get(row.team_id) ?? [];
        list.push(p);
        pendingCoachesByTeamId.set(row.team_id, list);
      });

      // Les événements de chaque équipe viennent désormais de la même
      // liste que "Prochains Événements" (familyEvents, plus bas) —
      // répartis par équipe côté client dans family-view.tsx, pour que les
      // deux onglets lisent la même source plutôt que deux requêtes
      // séparées qui pourraient diverger.
      players.forEach((p, i) => {
        playerTeamIdsList[i].forEach((teamId) => {
          const team = teamsById.get(teamId);
          if (!team) return;
          familyTeamCards.push({
            playerId: p.id,
            // Même correctif que familyRsvpPlayers plus haut : prénom réel
            // plutôt que "Toi", pour "Équipe de {prénom}".
            playerName: p.name,
            teamId,
            teamName: team.name,
            category: team.category,
            coaches: coachesByTeamId.get(teamId) ?? [],
            pendingCoaches: pendingCoachesByTeamId.get(teamId) ?? [],
            roster: rosterByTeamId.get(teamId) ?? [],
            ffbbUrl: team.ffbb_url,
            sortOrder: team.sort_order,
            pendingCoachNames: team.pending_coach_names,
          });
        });
      });
      familyTeamCards.sort(
        (a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)
      );
    }

    // Matchs/événements ponctuels (eventsRes) + entraînements du mois
    // affiché (trainingsRes) -- même principe que les blocs Bureau/Coach.
    const eventsData = [
      ...(eventsRes.data ?? []),
      ...(trainingsRes.data ?? []),
      ...(familySiblingMatchesRes.data ?? []),
    ].sort((a, b) => a.start_time.localeCompare(b.start_time));
    const familySiblingTeamIdSet = new Set(
      familySiblingTeamIds.filter((id) => !familySharedRsvpTeamIds.includes(id))
    );
    const eventIds = eventsData.map((e) => e.id);
    const familyCotisationRows = familyCotisationRes?.data ?? null;
    // Retour de Cindy du 15/09 ("côté Bureau c'est pareil") : voir
    // fetchPaidParticipantsByCollecteId plus haut.
    const familyPaidParticipantsByCollecteId = await fetchPaidParticipantsByCollecteId(
      supabase,
      collecteIdsFromEvents(eventsData),
      dbLimit
    );

    familyEvents = (eventsData ?? []).map((e) => {
      const team = e.teams as unknown as {
        id: string;
        name: string | null;
        category: string | null;
      } | null;
      const paidInfo = resolvePaidInfo(
        attachCotisationsToCollectes(e.collectes, familyPaidParticipantsByCollecteId)
      );
      return {
        id: e.id,
        title: e.title,
        event_type: e.event_type,
        isHome: e.is_home,
        attendanceRequestedAt: e.attendance_requested_at ?? null,
        cancelledAt: e.cancelled_at ?? null,
        cancelledReason: e.cancelled_reason ?? null,
        emarqueCode: e.emarque_code ?? null,
        teamScore: e.team_score ?? null,
        opponentScore: e.opponent_score ?? null,
        location: e.location,
        salle: e.salle,
        awayVenueAddress: e.away_venue_address ?? null,
        start_time: e.start_time,
        end_time: e.end_time,
        impactTime: e.impact_time ?? null,
        ffbbPhase: e.ffbb_phase ?? null,
        seriesId: e.series_id ?? null,
        notes: e.notes,
        isPaid: paidInfo.isPaid,
        collecteId: paidInfo.collecteId,
        paidAmount: paidInfo.paidAmount,
        paymentLink: paidInfo.paymentLink,
        paidParticipants: paidInfo.paidParticipants,
        teamId: team?.id ?? null,
        targetTeamIds: e.target_team_ids ?? null,
        targetProfileIds: e.target_profile_ids ?? null,
        targetProfileNotes: e.target_profile_notes ?? null,
        restrictedAudience: (e.restricted_audience as "BUREAU" | "COACHS" | null) ?? null,
        openToClubHelpers: Boolean(e.open_to_club_helpers),
        askCompanions: Boolean(e.ask_companions),
        teamName: resolveEventTeamName(team, e.target_team_ids ?? null, teamsById),
        rsvpCounts: { present: 0, absent: 0, late: 0, pending: 0 },
        // Retour de Cindy du 30/09 ("équipes sœurs") : un match de
        // familySiblingMatchesRes ci-dessus reste strictement consultable --
        // même marqueur déjà utilisé par toggleClubMatches() (calendar-
        // view.tsx) pour masquer bouton Présent/Absent et bloc Organisation
        // sur un événement "juste pour regarder".
        readOnlyExternal: Boolean(team && familySiblingTeamIdSet.has(team.id)),
        // Retour de Cindy du 30/09 ("besoins d'organisation ouverts entre
        // équipes sœurs") : même condition que readOnlyExternal ci-dessus.
        volunteeringOpen: Boolean(team && familySiblingTeamIdSet.has(team.id)),
      };
    });

    // Les rôles de TOUS les événements à venir, pas seulement de la
    // prochaine convocation : chaque carte du Planning porte son propre
    // panneau rôles/covoiturage (MatchTasksPanel), pas seulement celle du
    // prochain rendez-vous.
    const upcomingFamilyEventIds = familyEvents
      .filter((e) => new Date(e.start_time).getTime() >= Date.now())
      .map((e) => e.id);
    const familyCotisationIds = (familyCotisationRows ?? []).map((c) => c.id);
    // Effectif complet de toutes les équipes de la fratrie, pas seulement
    // ses propres enfants : "Qui sera là ?" doit pouvoir afficher les
    // coéquipiers ayant répondu Présent, pas juste Raphaël/Léonie. La RLS
    // (migration teammates_rsvp_visibility) ne laisse de toute façon
    // remonter que les lignes d'un coéquipier réel — ce filtre explicite
    // est une garde en plus, dans le même esprit que familyPlayerIds
    // ci-dessus pour les cotisations.
    const allRosterPlayerIds = Array.from(
      new Set(Array.from(rosterByTeamId.values()).flatMap((list) => list.map((p) => p.id)))
    );

    // Ces trois-là ne dépendent que de ce qui est déjà résolu ci-dessus,
    // mais pas les uns des autres — dernier groupe parallélisable de ce
    // bloc plutôt qu'à la queue leu leu.
    // Besoins d'organisation de TOUS les événements de la fratrie, pas
    // seulement ceux à venir — même raison que côté Bureau plus haut.
    // Ne dépend que de eventIds (déjà connu ci-dessus) : parti dans ce
    // même Promise.all au lieu d'un aller-retour séquentiel à part après
    // coup — même correctif que adminPromise/coachPromise plus haut.
    // Présences découpées en tranches d'événements (retour de Cindy du
    // 30/11) : une fratrie répartie sur plusieurs équipes approchait déjà
    // le plafond de 1000 lignes de Supabase (979 réponses mesurées ce jour)
    // -- au-delà, des présences auraient disparu sans erreur, comme côté
    // Bureau (voir chunkedQuery). Lancée à part, à côté du runBatched
    // ci-dessous plutôt que dedans : ses tranches prennent elles-mêmes leurs
    // jetons dbLimit, jamais en attente derrière une tâche de ce même lot.
    const familyRsvpRowsPromise =
      eventIds.length > 0 && allRosterPlayerIds.length > 0
        ? chunkedQuery(
            eventIds,
            // 150 (check-up du 02/12) : une seule requête dans la grande
            // majorité des cas -- chaque requête de plus coûte ~0,3 s de
            // vérification des droits en base, quel que soit le nombre de
            // lignes. chunkedQuery redécoupe tout seul si le plafond de
            // 1000 lignes est atteint.
            150,
            (chunk) =>
              supabase
                .from("rsvps")
                .select("event_id, player_id, status, companions")
                .in("event_id", chunk)
                .in("player_id", allRosterPlayerIds),
            dbLimit
          ).then(({ data, errors }) => ({ data, error: errors[0] ?? null }))
        : Promise.resolve(null);
    const [rsvpRowsRes, [familyPaymentRes, extraFamilyTasks, familyVolunteerNeedsData, familyMatchOfficialRolesData]] =
      await Promise.all([familyRsvpRowsPromise, runBatched(
        [
          () =>
            familyCotisationIds.length > 0
              ? supabase
                  .from("cotisation_payments")
                  .select("id, cotisation_id, amount, mode, detail, expected_cash_date, paid_at")
                  .in("cotisation_id", familyCotisationIds)
                  .order("paid_at", { ascending: false })
              : Promise.resolve(null),
          // Retour de Cindy du 16/09 (dédoublonnage Coach<->Famille) : pour
          // un compte qui cumule les deux casquettes sur les MÊMES équipes
          // (ex. Basile, dont les enfants jouent justement dans les
          // équipes qu'il coache -- vérifié en base, 188/188 événements en
          // commun), coachOrganisationTasks (déjà résolu juste au-dessus)
          // couvre déjà une partie ou la totalité de ces événements. On ne
          // redemande que ceux qui ne sont pas déjà connus -- si tout est
          // déjà couvert (cas Basile), getEventTasksByEventId([]) ne fait
          // même plus d'aller-retour à la base (retour anticipé de la
          // fonction sur un tableau vide).
          () => {
            const uncoveredEventIds = upcomingFamilyEventIds.filter(
              (id) => !(id in coachOrganisationTasks)
            );
            return clubDirectoryPromise
              .then(({ nameByPlayerId }) =>
                getEventTasksByEventId(supabase, uncoveredEventIds, dbLimit, nameByPlayerId)
              )
              .then((fetched) => {
                const merged: Record<string, EventTasksState> = { ...fetched };
                upcomingFamilyEventIds.forEach((id) => {
                  if (id in coachOrganisationTasks) merged[id] = coachOrganisationTasks[id];
                });
                return merged;
              });
          },
          // Retour de Cindy du 16/09 (dédoublonnage Bureau<->Famille, même
          // schéma que Coach juste plus haut) : eventIds ⊆ upcomingEventIds
          // quand bureauDataLoaded, adminVolunteerNeedsByEventId déjà résolu
          // couvre donc déjà ces événements. Retour de Cindy du 20/09
          // ("réduire le nombre de requêtes") : ce dédoublonnage s'arrêtait
          // à Bureau, jamais étendu à Coach alors que
          // coachVolunteerNeedsByEventId (déjà résolu juste au-dessus, même
          // fichier) couvre le même recouvrement d'événements que pour
          // getEventTasksByEventId/coachOrganisationTasks quelques lignes
          // plus haut -- même patron "uncoveredEventIds" repris ici.
          () => {
            if (bureauDataLoaded) {
              return Promise.resolve(
                Object.fromEntries(
                  eventIds.map((id) => [id, adminVolunteerNeedsByEventId[id] ?? []])
                )
              );
            }
            const uncoveredEventIds = eventIds.filter(
              (id) => !(id in coachVolunteerNeedsByEventId)
            );
            if (uncoveredEventIds.length === 0) {
              return Promise.resolve(
                Object.fromEntries(
                  eventIds.map((id) => [id, coachVolunteerNeedsByEventId[id] ?? []])
                )
              );
            }
            return clubDirectoryPromise
              .then(({ nameByPlayerId, nameByBenevoleId }) =>
                getVolunteerNeedsByEventId(supabase, uncoveredEventIds, dbLimit, nameByPlayerId, nameByBenevoleId)
              )
              .then((fetched) => {
                const merged = { ...fetched };
                eventIds.forEach((id) => {
                  if (id in coachVolunteerNeedsByEventId) merged[id] = coachVolunteerNeedsByEventId[id];
                });
                return merged;
              });
          },
          // "Organisation match à domicile" (retour de Cindy du 17/09) :
          // même dédoublonnage Bureau<->Famille que juste au-dessus, étendu
          // à Coach le 20/09 pour la même raison.
          () => {
            if (bureauDataLoaded) {
              return Promise.resolve(
                Object.fromEntries(
                  eventIds.map((id) => [id, adminMatchOfficialRolesByEventId[id] ?? []])
                )
              );
            }
            const uncoveredEventIds = eventIds.filter(
              (id) => !(id in coachMatchOfficialRolesByEventId)
            );
            if (uncoveredEventIds.length === 0) {
              return Promise.resolve(
                Object.fromEntries(
                  eventIds.map((id) => [id, coachMatchOfficialRolesByEventId[id] ?? []])
                )
              );
            }
            return clubDirectoryPromise
              .then(({ nameByPlayerId }) =>
                getMatchOfficialRolesByEventId(supabase, uncoveredEventIds, dbLimit, nameByPlayerId)
              )
              .then((fetched) => {
                const merged = { ...fetched };
                eventIds.forEach((id) => {
                  if (id in coachMatchOfficialRolesByEventId)
                    merged[id] = coachMatchOfficialRolesByEventId[id];
                });
                return merged;
              });
          },
        ],
        // dbLimit partagé (voir lib/batch.ts / le bloc Bureau plus haut).
        dbLimit
      )]);
    logQueryErrors("Famille (rsvps/paiements)", { rsvpRowsRes, familyPaymentRes });
    familyVolunteerNeedsByEventId = familyVolunteerNeedsData;
    familyMatchOfficialRolesByEventId = familyMatchOfficialRolesData;

    // familyRsvpStatusByKey (boutons Présent/Absent de ses propres enfants)
    // reste construit directement ici — un usage différent (statut d'UN
    // joueur précis) de rsvpsByEvent juste en dessous (statut de TOUT
    // l'effectif d'un événement, pour les compteurs/la liste des présents).
    (rsvpRowsRes?.data ?? []).forEach((r) => {
      familyRsvpStatusByKey[`${r.event_id}:${r.player_id}`] = r.status;
    });

    // Retour de Cindy du 31/08 : même calcul que Bureau/Coach
    // (buildRsvpCounts/buildPresentPlayers, voir en tête de fichier) —
    // reprend la requête de Famille, plus prudente (filtrée aussi par
    // player_id, pas seulement par event_id), inchangée. Un événement
    // club-wide (teamId ET targetTeamIds null, ex. stage d'été) n'a pas
    // d'effectif d'équipe : ni pastille ni liste, comme avant ce
    // correctif. Un événement ciblant des équipes précises (targetTeamIds,
    // retour d'audit du 28/08) prend l'union dédupliquée de leurs rosters,
    // même principe que rosterSize plus haut dans ce fichier.
    const rsvpsByEvent = buildRsvpStatusByEvent(rsvpRowsRes?.data ?? []);
    // Retour de Cindy du 11/09 ("qui est absent ?") : toutes les équipes de
    // TOUTE la famille (enfants + le parent lui-même s'il joue) -- ce même
    // jeu alimente ensuite "Mon équipe" ET "Mes enfants" (buildFamilyView,
    // filtré par sous-ensemble plus bas), donc aussi large que nécessaire
    // pour les deux sans jamais dépasser les équipes réelles de la
    // famille.
    const familyOwnTeamIds = new Set(familyRsvpPlayers.flatMap((p) => p.teamIds));
    familyEvents.forEach((e) => {
      const roster = e.teamId
        ? rosterByTeamId.get(e.teamId) ?? []
        : e.targetTeamIds
          ? Array.from(
              new Map(
                e.targetTeamIds
                  .flatMap((id) => rosterByTeamId.get(id) ?? [])
                  .map((p) => [p.id, p] as const)
              ).values()
            )
          : [];
      e.rsvpCounts = buildRsvpCounts(rsvpsByEvent, e.id, roster);
      // ownFamilyRoster (pas roster) pour presentPlayers/absentPlayers :
      // roster ci-dessus reste l'union COMPLÈTE d'un événement
      // multi-équipes (bon pour rsvpCounts, un comptage sans identité),
      // mais un tournoi ciblant l'équipe de l'enfant ET une autre ne doit
      // jamais montrer à cette famille les noms des joueurs de l'autre
      // équipe -- même principe que côté Coach plus haut.
      const ownFamilyTeamIds = e.teamId
        ? familyOwnTeamIds.has(e.teamId)
          ? [e.teamId]
          : []
        : (e.targetTeamIds ?? []).filter((id) => familyOwnTeamIds.has(id));
      const ownFamilyRoster = Array.from(
        new Map(
          ownFamilyTeamIds.flatMap((id) => rosterByTeamId.get(id) ?? []).map((p) => [p.id, p] as const)
        ).values()
      );
      // Événement "tout le club" (ni équipe ni équipes ciblées, ex. le Noël
      // de l'UBAC) avec la question des accompagnants : aucun effectif
      // d'équipe, donc les licenciés de CETTE famille seulement -- sinon le
      // compteur disparaissait au premier rafraîchissement (retour de Cindy
      // du 19/11).
      const familyRosterForEvent =
        e.askCompanions && !e.teamId && !e.targetTeamIds?.length
          ? playerRows.map((p) => ({ id: p.id, first_name: p.first_name, last_name: p.last_name }))
          : ownFamilyRoster;
      e.presentPlayers = buildPresentPlayers(rsvpsByEvent, e.id, familyRosterForEvent);
      if (e.askCompanions) {
        const myFamilyInEvent = familyRosterForEvent.filter((p) => familyPlayerIdSet.has(p.id));
        e.companionsFamilyIds = myFamilyInEvent.map((p) => p.id);
        e.companionsByPlayerId = buildCompanionsByPlayer(rsvpsByEvent, e.id, myFamilyInEvent);
      }
      e.absentPlayers = buildAbsentPlayers(rsvpsByEvent, e.id, ownFamilyRoster);
      e.pendingPlayers = buildPendingPlayers(rsvpsByEvent, e.id, ownFamilyRoster);
    });

    if (familyCotisationRows) {
      const familyPaymentsByCotisationId = new Map<string, CotisationPayment[]>();
      (familyPaymentRes?.data ?? []).forEach((p) => {
        const list = familyPaymentsByCotisationId.get(p.cotisation_id) ?? [];
        list.push({
          id: p.id,
          amount: p.amount,
          mode: p.mode,
          detail: p.detail,
          expectedCashDate: p.expected_cash_date,
          paidAt: p.paid_at,
        });
        familyPaymentsByCotisationId.set(p.cotisation_id, list);
      });
      // Retour de Cindy du 15/09 : remplace l'embed players(...) retiré de
      // la requête cotisations plus haut -- mêmes champs, puisés dans
      // cotisationPlayerFieldsRes/cotisationPlayerTeamsRes chargés à part
      // juste au-dessus, jamais réévalués par ligne de cotisations.
      // mapCotisationRow lui-même ne change pas : il continue de recevoir
      // exactement la même forme (players.team_players[0].teams.category).
      const familyCotisationPlayerFieldsById = new Map(
        (cotisationPlayerFieldsRes?.data ?? []).map((p) => [
          p.id,
          {
            first_name: p.first_name,
            last_name: p.last_name,
            category: p.category,
            membership_type: p.membership_type,
            fbi_status: p.fbi_status,
          },
        ])
      );
      const familyCotisationTeamsByPlayerId = new Map<string, { name: string | null; category: string | null }[]>();
      (cotisationPlayerTeamsRes?.data ?? []).forEach((tp) => {
        const team = tp.teams as unknown as { name: string | null; category: string | null } | null;
        if (!team) return;
        const list = familyCotisationTeamsByPlayerId.get(tp.player_id) ?? [];
        list.push(team);
        familyCotisationTeamsByPlayerId.set(tp.player_id, list);
      });
      familyCotisations = familyCotisationRows.map((c) => {
        const playerFields = familyCotisationPlayerFieldsById.get(c.player_id);
        const playerTeams = familyCotisationTeamsByPlayerId.get(c.player_id) ?? [];
        return mapCotisationRow(
          {
            ...c,
            players: playerFields ? { ...playerFields, team_players: playerTeams.map((t) => ({ teams: t })) } : null,
          },
          familyPaymentsByCotisationId
        );
      });
    }

    // eventTasksByEventId (zone prioritaire) n'est fusionné qu'après le
    // "await Promise.all(...)" plus bas — voir priorityZonePromise — pour
    // que ce bloc n'ait pas à l'attendre pendant son propre calcul.
    familyOrganisationTasks = extraFamilyTasks;
  }
  })();

  // Les trois blocs Bureau/Coach/Famille ci-dessus tournent en parallèle
  // (voir commentaire au-dessus de adminPromise), rejoints par
  // clubReportsPromise (retour de Cindy du 2026-09-02) et priorityZonePromise
  // (retour de Cindy du 2026-09-02, correctif de lenteur) : on attend ici
  // le plus lent des cinq, juste avant le premier endroit qui lit leurs
  // résultats.
  const [, , , , priorityZone] = await Promise.all([
    adminPromise,
    coachPromise,
    familyPromise,
    clubReportsPromise,
    priorityZonePromise,
  ]);
  const {
    eventRoleTypes,
    sponsorDisplay,
    eventTasksByEventId,
    carpoolOffersByEventId,
  } = priorityZone;
  // Fusionné seulement maintenant (voir les commentaires dans
  // familyPromise plus haut) : ce bloc avait déjà fini de construire son
  // propre "extra" avant que priorityZonePromise soit forcément résolue,
  // donc pas besoin d'un await de plus à l'intérieur — juste ce merge une
  // fois tout le monde revenu. Plus de merge côté coach ici (retour de
  // Cindy du 24/09, refonte "Organisation & Bilan") : coachOrganisationTasks
  // n'alimentait plus que "Planning & Rôles" (supprimé) -- eventTasksByEventId
  // reste calculé pour Famille (convocationCards), simplement plus fusionné
  // dans une variable Coach devenue sans lecteur.
  familyOrganisationTasks = { ...eventTasksByEventId, ...familyOrganisationTasks };

  // category: m.teams[0]?.category ?? m.teams[0]?.name (retour de Cindy du
  // 24/09, "U13 ou Senior Z mal nommé... prendre en compte le tableau des
  // membres") : m.category est le même champ figé que players.category
  // (mapCotisationRow, ligne ~408 plus haut) -- rempli une fois à l'import,
  // jamais mis à jour ensuite par un changement d'équipe. m.teams vient de
  // teamsByPlayerId (team_players -> teams), la même donnée que la colonne
  // "Équipe(s)" de Membres -- m.category en dernier repli seulement (aucune
  // équipe affectée du tout).
  const adminBirthdayMembers: BirthdaySource[] = isAdmin
    ? adminMembers
        .filter((m) => !m.archivedAt)
        .map((m) => ({
          id: m.id,
          firstName: m.firstName,
          lastName: m.lastName,
          birthDate: m.birthDate,
          category: m.teams[0]?.category ?? m.teams[0]?.name ?? m.category,
        }))
    : [];

  const coachBirthdayMembers: BirthdaySource[] = isCoach
    ? // coachMemberDetailsByPlayerId indexe la même fiche sous deux clés
      // pour une ligne Coach (id joueur ET id compte, voir plus haut) :
      // Object.values() la comptait donc deux fois sans ce dédoublonnage
      // par m.id, et affichait le même anniversaire deux fois dans le
      // widget. Un membre archivé (parti du club) ne doit plus non plus y
      // figurer — filtre absent jusqu'ici côté Coach, déjà présent côté
      // Bureau juste au-dessus. coachScopedMemberIds (retour de Cindy du
      // 30/08, même cause que le calendrier de "Équipe(s) coachée(s)"
      // corrigé juste avant) exclut l'équipe où le coach joue lui-même :
      // sans ça, l'anniversaire d'un coéquipier de Basile à Séniors M
      // apparaissait dans SON widget de coach, alors que "Mon équipe" a
      // déjà le sien.
      // category : même correctif que adminBirthdayMembers juste au-dessus
      // (m.category figé, m.teams à jour).
      Array.from(new Map(Object.values(coachMemberDetailsByPlayerId).map((m) => [m.id, m])).values())
        .filter((m) => !m.archivedAt && coachScopedMemberIds.has(m.id))
        .map((m) => ({
        id: m.id,
        firstName: m.firstName,
        lastName: m.lastName,
        birthDate: m.birthDate,
        category: m.teams[0]?.category ?? m.teams[0]?.name ?? m.category,
      }))
    : [];

  // Retour de Cindy du 09/11 ("basculer le bandeau 'Cette semaine' dans le
  // Tableau de bord, pas l'ajouter en plus") : calculé ici (avant les blocs
  // Bureau/Coach/Famille ci-dessous, qui en ont chacun besoin pour le
  // transmettre à leur propre vue) plutôt que juste avant le `return` comme
  // avant -- buildCoachWeekEvent/buildFamilyWeekEvent restent définies plus
  // bas (hoisting des déclarations `function`, aucun souci d'ordre), mais
  // les données qu'elles ferment (coachEvents, familyEvents, et tout ce
  // qu'elles lisent) doivent déjà exister à cet endroit du fichier.
  const showHeaderWeekBanner = isCoach || players.length > 0;
  const headerWeekEvents: WeekStripEvent[] = showHeaderWeekBanner
    ? Array.from(
        new Map(
          [
            ...coachEvents.map((e): [string, WeekStripEvent] => [e.id, buildCoachWeekEvent(e)]),
            ...familyEvents.map((e): [string, WeekStripEvent] => [e.id, buildFamilyWeekEvent(e)]),
          ]
        ).values()
      )
    : [];

  // Lancées tout en haut (voir officialsTrombinoscopePromise), déjà
  // terminées depuis longtemps à ce stade dans l'immense majorité des cas.
  const [officialsTrombinoscopeRes, featuredHighlights] = await Promise.all([
    officialsTrombinoscopePromise,
    featuredHighlightsPromise,
  ]);
  const officialsTrombinoscopePath =
    officialsTrombinoscopeRes.data?.officials_trombinoscope_path ?? null;
  // Feuilles de match (12/11) : lien Drive, transmis UNIQUEMENT aux onglets
  // Bureau et Coach (MatchSheetsProvider ci-dessous) -- jamais aux espaces
  // Famille/Mon équipe/Enfant.
  const matchSheetsUrl =
    (officialsTrombinoscopeRes.data as { match_sheets_url?: string | null } | null)?.match_sheets_url ?? null;

  const tabs: DashboardTab[] = [];

  // Retour de Cindy du 29/08, après discussion : plus aucun repli/fusion
  // entre identités — quatre onglets indépendants (Bureau / Équipe(s)
  // coachée(s) / Mon équipe / Mon enfant ou Mes enfants), chacun affiché
  // seulement s'il s'applique. "Mon équipe" et "Mes enfants" sont le MÊME
  // composant FamilyView, réutilisé deux fois avec un sous-ensemble
  // différent de familyRsvpPlayers (isSelf true/false) plutôt qu'un seul
  // onglet "Ma famille" mélangeant sa propre fiche et ses enfants sous un
  // même sélecteur de pastilles — c'est justement ce mélange qu'Émilie
  // ROBERT (Trésorière + joueuse Loisirs F + maman) trouvait confus.
  // Élimine au passage l'ancien cas particulier "coach sans enfant" (sa
  // fiche perso noyée dans l'onglet Équipe, voir showOwnPlayerSummary
  // dans coach-view.tsx) : "Mon équipe" s'affiche pareil pour tout le
  // monde qui a une fiche joueur, qu'il coache ou non par ailleurs.
  const myTeamRsvpPlayers = familyRsvpPlayers.filter((p) => p.isSelf);
  // Retour de Cindy du 29/08 (cas de Basile, qui coache les deux équipes de
  // ses filles) : un enfant dont TOUTES les équipes sont déjà coachées par
  // cette personne fait doublon avec l'onglet "Équipe(s) coachée(s)" (mêmes
  // matchs/entraînements) — on ne le liste pas dans "Mes enfants". Un enfant
  // dans une équipe qu'elle ne coache pas (ou sans équipe assignée) reste
  // affiché normalement.
  const myChildrenRsvpPlayers = familyRsvpPlayers.filter(
    (p) =>
      !p.isSelf &&
      !(p.teamIds.length > 0 && p.teamIds.every((id) => coachedTeamIds.has(id)))
  );

  // Retour de Cindy du 13/09 ("ce que tu mettrais dans le tableau de
  // bord... l'espace en lui-même") : "Mon équipe" et "Mes enfants" sont le
  // même composant (FamilyView) réutilisé deux fois avec un sous-ensemble
  // différent de joueurs (voir le commentaire au-dessus) -- donc deux
  // résumés distincts, chacun sur l'union des équipes de SON sous-ensemble
  // (space-dashboard.ts cumule déjà plusieurs équipes tout seul). Requêtes
  // seulement pour l'onglet réellement actif (activeTab === "own-team"/
  // "children", même discipline que buildFamilyView plus bas, jamais
  // construit pour un onglet qui n'est pas affiché) -- un tableau vide fait
  // rendre getSpaceDashboardSummary son repli à zéro sans la moindre
  // requête (voir son court-circuit dans space-dashboard.ts).
  // Retour de Cindy du 30/09 ("équipes sœurs") : ids des équipes réelles
  // ci-dessus ENRICHIS de leurs déclinaisons sœurs (U13M-1↔U13M-2...) --
  // le filtre anti-équipe-mère du Tableau de bord (listTeamsForOfficialMatches,
  // space-dashboard.ts) continue de s'appliquer normalement dessus. Calculé
  // par sous-ensemble précis (own-team vs children), pas sur toute la
  // fratrie combinée, pour ne jamais montrer à "Mon équipe" la sœur d'une
  // équipe d'un enfant (et inversement).
  // Calculé et lancé tout en haut (familyDashboardSummaryPromise), pour
  // l'onglet actif seulement ; l'autre reçoit le repli à zéro sans requête.
  const emptyFamilySummary = await getSpaceDashboardSummary(supabase, [], "family", [], dbLimit);
  const activeFamilySummary = familyDashboardSummaryPromise
    ? await familyDashboardSummaryPromise
    : emptyFamilySummary;
  const familyOwnTeamDashboardSummary =
    activeTab === "own-team" ? activeFamilySummary : emptyFamilySummary;
  const familyChildrenDashboardSummary =
    activeTab === "children" ? activeFamilySummary : emptyFamilySummary;

  // showChildAccess (audit visuel du 12/11) : le bloc "Accès enfant" ne vit
  // que dans "Mes enfants" -- il était aussi répété dans "Mon équipe" d'un
  // parent qui joue lui-même. Gardé dans "Mon équipe" seulement quand
  // l'onglet "Mes enfants" n'existe pas (enfants déjà couverts par une
  // équipe coachée, voir hasChildrenTab) : sinon il deviendrait introuvable.
  function buildFamilyView(
    rsvpPlayers: typeof familyRsvpPlayers,
    dashboardSummary: SpaceDashboardSummary,
    showChildAccess: boolean
  ) {
    return (
      <FamilyView
        showChildAccess={showChildAccess}
        events={familyEvents}
        rsvpPlayers={rsvpPlayers}
        rsvpStatusByKey={familyRsvpStatusByKey}
        birthdayMembers={familyBirthdayMembers}
        teamCards={familyTeamCards}
        clubTeams={familyAllClubTeams}
        tasksByEventId={familyOrganisationTasks}
        carpoolByEventId={carpoolOffersByEventId}
        eventRoles={eventRoleTypes}
        volunteerNeedsByEventId={familyVolunteerNeedsByEventId}
        cotisations={familyCotisations}
        penalites={familyPenalites}
        sponsorDisplay={sponsorDisplay}
        dashboardSummary={dashboardSummary}
        officialsTrombinoscopePath={officialsTrombinoscopePath}
        headerWeekEvents={headerWeekEvents}
        showHeaderWeekBanner={showHeaderWeekBanner}
        featuredHighlights={featuredHighlights}
      />
    );
  }

  // Retour de Cindy du 04/09 : chaque bloc ci-dessous garde sa condition
  // d'ÉLIGIBILITÉ (isAdmin/isCoach/hasOwnTeamTab/hasChildrenTab, connues
  // avant toute grosse requête -- voir plus haut) pour que le bouton de
  // l'onglet apparaisse toujours, même inactif. Seul `content` devient
  // conditionnel à `activeTab` : un onglet inactif n'affiche jamais ses
  // props réelles (elles seraient de toute façon vides, ce bloc n'a pas
  // tourné), juste `null` -- DashboardTabs ne rend que l'onglet actif,
  // ce `null` n'est donc jamais visible tant qu'on ne clique pas dessus
  // (ce qui redemande la page avec ?tab=... et fait de LUI l'actif).
  if (isAdmin) {
    // Retour de Cindy du 13/09 ("ce que tu mettrais dans le tableau de
    // bord") : club entier, seulement quand cet onglet est réellement
    // affiché -- lancé tout en haut (adminDashboardSummaryPromise) ; []
    // sinon fait rendre à getSpaceDashboardSummary son repli à zéro sans la
    // moindre requête (voir son court-circuit dans space-dashboard.ts).
    const adminDashboardSummary = adminDashboardSummaryPromise
      ? await adminDashboardSummaryPromise
      : await getSpaceDashboardSummary(supabase, [], "bureau", [], dbLimit);
    tabs.push({
      key: "admin",
      label: "Bureau",
      // Retour de Cindy du 11/09 ("réutiliser le langage visuel déjà en
      // place") : même icône que le badge Bureau existant (members-table.tsx).
      icon: "shield",
      content:
        activeTab === "admin" ? (
          <MatchSheetsProvider url={matchSheetsUrl}>
          <AdminView
            dashboardSummary={adminDashboardSummary}
            allowedBriques={viewerAllowedBriques}
            teams={adminTeams}
            allProfiles={allProfilesForAdmin}
            cotisations={adminCotisations}
            collectes={adminCollectes}
            categoryTariffs={adminCategoryTariffs}
            upcomingEvents={adminUpcomingEvents}
            contactPhoneByPlayerId={adminContactPhoneByPlayerId}
            contactEmailByPlayerId={adminContactEmailByPlayerId}
            members={adminMembers}
            birthdayMembers={adminBirthdayMembers}
            canonicalTeamRefs={canonicalTeamRefs}
            sponsors={adminSponsors}
            inventoryItems={adminInventoryItems}
            sponsorDisplay={sponsorDisplay}
            accessProfiles={adminAccessProfiles}
            unlinkedAccounts={adminUnlinkedAccounts}
            penalites={adminPenalites}
            buvette={adminBuvette}
            automationSettings={adminAutomationSettings}
            eventRoles={eventRoleTypes}
            volunteerNeedsByEventId={adminVolunteerNeedsByEventId}
            rsvpStatusByKey={adminRsvpStatusByKey}
            seasonVolunteerTallyByPlayerId={adminSeasonVolunteerTallyByPlayerId}
            seasonVolunteerGuestEntries={adminSeasonVolunteerGuestEntries}
            clubReports={clubReports}
            ownPlayerId={ownPlayerId}
            trombinoscopeByTeamId={adminTrombinoscopeByTeamId}
            officialsTrombinoscopePath={officialsTrombinoscopePath}
            headerWeekEvents={headerWeekEvents}
            showHeaderWeekBanner={showHeaderWeekBanner}
            featuredHighlights={featuredHighlights}
            featuredHighlightsAdmin={adminFeaturedHighlights}
            featuredHighlightsEventOptions={adminUpcomingEvents}
          />
          </MatchSheetsProvider>
        ) : null,
    });
  }

  if (isCoach) {
    // Retour de Cindy du 13/09 : équipe(s) réellement coachée(s)
    // (coachedTeams, connu avant coachPromise, même source que le libellé
    // juste en dessous) -- jamais celles où cette personne n'est que
    // joueur, celles-là vivent dans "Mon équipe". Même discipline que
    // adminDashboardSummary plus haut : requête seulement pour l'onglet
    // actif.
    // Retour de Cindy du 30/09 ("équipes sœurs") : équipes coachées +
    // déclinaisons sœurs, lancé dans coachPromise dès que ces équipes sont
    // connues (coachDashboardSummaryPromise) -- repli à zéro sans requête
    // quand l'onglet Coach n'est pas l'actif.
    const coachDashboardSummary = coachDashboardSummaryPromise
      ? await coachDashboardSummaryPromise
      : await getSpaceDashboardSummary(supabase, [], "coach", [], dbLimit);
    tabs.push({
      key: "coach",
      // Retour de Cindy du 29/08 : "Équipe" tout court prêtait à confusion
      // une fois "Mon équipe" introduit à côté (celui-là, c'est là où on
      // JOUE soi-même) — "coachée(s)" lève l'ambiguïté d'un coup d'œil.
      // coachedTeams (connu avant coachPromise) plutôt que
      // coachTeamsWithRoster (vide tant que ce bloc n'a pas tourné) : le
      // libellé reste correct même quand cet onglet n'est pas l'actif.
      // Audit visuel du 12/11 : "Coach" tout court -- "Équipes coachées"
      // était coupé sur téléphone ("Équipes coachées...") et "Coach" ne se
      // confond pas avec "Mon équipe".
      label: "Coach",
      // Retour de Cindy du 11/09 : même icône que le rond "Coach"
      // (team-selector-pills.tsx).
      icon: "clipboard",
      content:
        activeTab === "coach" ? (
          <MatchSheetsProvider url={matchSheetsUrl}>
          <CoachView
            teams={coachTeamsWithRoster}
            events={coachEvents}
            contactPhoneByPlayerId={coachContactPhoneByPlayerId}
            contactEmailByPlayerId={coachContactEmailByPlayerId}
            memberDetailsByPlayerId={coachMemberDetailsByPlayerId}
            rsvpPlayers={coachRsvpPlayers}
            rsvpStatusByKey={coachRsvpStatusByKey}
            teamRoleByTeamId={coachTeamRoleByTeamId}
            clubTeams={coachClubTeams}
            inventoryItems={coachInventoryItems}
            birthdayMembers={coachBirthdayMembers}
            seasonVolunteerTallyByPlayerId={coachSeasonVolunteerTallyByPlayerId}
            seasonVolunteerGuestEntries={coachSeasonVolunteerGuestEntries}
            eventRoles={eventRoleTypes}
            volunteerNeedsByEventId={coachVolunteerNeedsByEventId}
            ownPlayerId={ownPlayerId}
            penalites={coachPenalites}
            sponsorDisplay={sponsorDisplay}
            clubReports={clubReports}
            currentUserId={user.id}
            dashboardSummary={coachDashboardSummary}
            trombinoscopeByTeamId={coachTrombinoscopeByTeamId}
            officialsTrombinoscopePath={officialsTrombinoscopePath}
            headerWeekEvents={headerWeekEvents}
            showHeaderWeekBanner={showHeaderWeekBanner}
            featuredHighlights={featuredHighlights}
          />
          </MatchSheetsProvider>
        ) : null,
    });
  }

  // "Mon équipe" : la propre fiche joueur de la personne (sa cotisation,
  // sa présence, ses pénalités, le WhatsApp de SON équipe) — dès qu'elle
  // en a une, qu'elle coache par ailleurs ou non. Toujours une identité
  // unique, jamais de sélecteur de pastilles à construire ici.
  // hasOwnTeamTab (connu avant familyPromise) plutôt que
  // myTeamRsvpPlayers.length > 0 (vide tant que ce bloc n'a pas tourné) :
  // le bouton doit apparaître même quand cet onglet n'est pas l'actif.
  if (hasOwnTeamTab) {
    tabs.push({
      key: "own-team",
      label: "Mon équipe",
      // Retour de Cindy du 11/09 : même icône que le rond "Joueur"
      // (team-selector-pills.tsx).
      icon: "shirt",
      content:
        activeTab === "own-team"
          ? buildFamilyView(myTeamRsvpPlayers, familyOwnTeamDashboardSummary, !hasChildrenTab)
          : null,
    });
  }

  // "Mon enfant"/"Mes enfants" : uniquement les enfants, jamais mélangés
  // avec sa propre fiche — le sélecteur de pastilles de FamilyView ne sert
  // plus qu'à choisir entre eux quand il y en a plusieurs. Même principe
  // que ci-dessus : hasChildrenTab pour le bouton, childrenCountEarly
  // (players, connu avant familyPromise) pour le singulier/pluriel du
  // libellé même inactif.
  if (hasChildrenTab) {
    const childrenCountEarly = players.filter((p) => !p.isSelf).length;
    tabs.push({
      key: "children",
      label: childrenCountEarly > 1 ? "Mes enfants" : "Mon enfant",
      // Retour de Cindy du 11/09 ("mes enfants aussi le mérite") : icône
      // neutre (dashboard-tabs.tsx), distincte du "shirt" de "Mon équipe".
      icon: "users",
      content:
        activeTab === "children"
          ? buildFamilyView(myChildrenRsvpPlayers, familyChildrenDashboardSummary, true)
          : null,
    });
  }

  // Bandeau "Cette semaine" de l'en-tête (retour de Cindy/Sandrine Manzelle
  // du 2026-08-24) : jamais pour le Bureau — seulement côté Coach et/ou
  // Parent. Fusion coachEvents + familyEvents (dédoublonnée par id) pour
  // que quelqu'un qui cumule les deux casquettes (ex. Sandrine Manzelle)
  // voie tout d'un coup d'œil sans avoir à choisir un onglet d'abord.
  //
  // Retour de Cindy du 2026-09-01 ("pouvoir dire présent ou absent et les
  // besoins en organisation, comme les autres cartes") : chaque événement
  // garde maintenant son origine (source) au lieu de la perdre à la
  // fusion — une famille répond présent/absent pour ses enfants, un coach
  // ne répond jamais pour son propre match (même règle que
  // calendar-view.tsx). familyEvents est fusionné EN DERNIER : si le même
  // événement existe des deux côtés (double casquette), c'est la version
  // "family" qui l'emporte dans le Map, exactement comme avant.
  // Retour de Cindy du 13/09 : même bug que respondingPlayers dans
  // calendar-view.tsx (voir son commentaire) -- teamId ET targetTeamIds
  // tous deux vides encode "Tous les groupes", pas "personne n'est
  // concerné".
  function respondingPlayersFor(
    event: AdminUpcomingEvent,
    players: { id: string; name: string; teamIds: string[] }[]
  ) {
    const isClubWideEvent = !event.teamId && (!event.targetTeamIds || event.targetTeamIds.length === 0);
    return players.filter(
      (p) =>
        isClubWideEvent ||
        (event.teamId && p.teamIds.includes(event.teamId)) ||
        (event.targetTeamIds?.some((id) => p.teamIds.includes(id)) ?? false)
    );
  }
  function buildCoachWeekEvent(e: AdminUpcomingEvent): WeekStripEvent {
    return {
      id: e.id,
      title: e.title,
      eventType: e.event_type,
      startTime: e.start_time,
      endTime: e.end_time,
      impactTime: e.impactTime,
      notes: e.notes,
      cancelledAt: e.cancelledAt,
      cancelledReason: e.cancelledReason,
      isPaid: e.isPaid,
      paymentLink: e.paymentLink,
      location: e.location,
      salle: e.salle,
      awayVenueAddress: e.awayVenueAddress,
      isHome: e.isHome,
      teamName: e.teamName,
      teamId: e.teamId,
      source: "coach",
      rsvpPlayers: [],
      rsvpCounts: e.rsvpCounts,
      presentPlayers: e.presentPlayers ?? [],
      absentPlayers: e.absentPlayers ?? [],
      pendingPlayers: e.pendingPlayers ?? [],
      roles: [],
      tasks: {},
      carpool: [],
      showCarpool: false,
      needs: coachVolunteerNeedsByEventId[e.id] ?? [],
      openToClubHelpers: e.openToClubHelpers,
      matchOfficials: coachMatchOfficialRolesByEventId[e.id] ?? [],
      matchOfficialsEnabled: true,
      // Retour de Cindy du 30/09 ("équipes sœurs") -- corrigé après coup
      // (audit du 30/09) : sans ce champ, un match d'équipe sœur montrait
      // les vrais boutons de gestion dans le bandeau "Cette semaine".
      readOnlyExternal: e.readOnlyExternal,
    };
  }
  function buildFamilyWeekEvent(e: AdminUpcomingEvent): WeekStripEvent {
    const respondingPlayers = respondingPlayersFor(e, familyRsvpPlayers);
    return {
      id: e.id,
      title: e.title,
      eventType: e.event_type,
      startTime: e.start_time,
      endTime: e.end_time,
      impactTime: e.impactTime,
      notes: e.notes,
      cancelledAt: e.cancelledAt,
      cancelledReason: e.cancelledReason,
      isPaid: e.isPaid,
      paymentLink: e.paymentLink,
      location: e.location,
      salle: e.salle,
      awayVenueAddress: e.awayVenueAddress,
      isHome: e.isHome,
      teamName: e.teamName,
      teamId: e.teamId,
      source: "family",
      rsvpPlayers: respondingPlayers.map((p) => ({
        id: p.id,
        name: p.name,
        status: familyRsvpStatusByKey[`${e.id}:${p.id}`] ?? "PENDING",
      })),
      rsvpCounts: e.rsvpCounts,
      presentPlayers: e.presentPlayers ?? [],
      absentPlayers: e.absentPlayers ?? [],
      pendingPlayers: e.pendingPlayers ?? [],
      roles: rolesForEventType(eventRoleTypes, e.event_type),
      tasks: familyOrganisationTasks[e.id] ?? {},
      carpool: carpoolOffersByEventId[e.id] ?? [],
      showCarpool: shouldOfferCarpool(e),
      needs: familyVolunteerNeedsByEventId[e.id] ?? [],
      openToClubHelpers: e.openToClubHelpers,
      matchOfficials: familyMatchOfficialRolesByEventId[e.id] ?? [],
      matchOfficialsEnabled: true,
    };
  }
  // Retour de Cindy du 2026-09-01 (capture d'écran de Basile — Bureau ET
  // coach ET joueur Séniors M, "Bureau" écrasait tout) : le !isAdmin
  // d'origine (retour du 24/08, "jamais pour le Bureau") visait le Bureau
  // PUR, sans équipe coachée ni fiche joueur — pas quelqu'un qui cumule
  // aussi une de ces deux casquettes. isCoach/players.length restent à
  // zéro pour un Bureau pur, donc retirer isAdmin d'ici ne change rien
  // pour lui ; ça répare seulement le cumul (Basile et les futurs cas
  // similaires).
  // Retour du Bureau du 04/11 ("U9 Mixte, un seul coach pour 25+ enfants") :
  // requête neuve, minimale, séparée des requêtes Bureau/Coach/Famille
  // (volontairement scopées par équipe, voir EVENTS_SELECT_COLUMNS plus
  // haut) -- celles-ci ne verraient jamais un entraînement d'une équipe
  // dont le viewer ne fait pas partie. Visible par TOUT compte connecté
  // (contrairement à showHeaderWeekBanner plus bas, qui masque WeekStripBanner
  // pour un Bureau pur sans équipe coachée/fiche joueur), donc jamais
  // conditionnée par isCoach/players.length ici. Lancée tout en haut de la
  // page (openHelperPromise), jamais attendue avant ce point.
  const { openHelperEventsRaw, openHelperNeedsByEventId } = await openHelperPromise;
  // Retour de Cindy du 05/11 ("un entraînement par un entraînement, un pop
  // up par semaine") : une équipe peut avoir plusieurs occurrences futures
  // déjà flaggées (toute la saison, voir create-event-form.tsx) -- une
  // seule carte par équipe affichée à la fois, la PLUS PROCHE
  // (openHelperEventsRaw déjà trié par start_time croissant, donc le
  // premier rencontré par team_id est le bon). La suivante prend le
  // relais d'elle-même une fois celle-ci passée (filtre
  // gte(start_time, maintenant) plus haut).
  const seenTeamIds = new Set<string | null>();
  const clubHelperEvents: ClubHelperEvent[] = (openHelperEventsRaw ?? [])
    .map((e) => {
      const need = (openHelperNeedsByEventId[e.id] ?? []).find(
        (n) => n.roleCode === ACCOMPAGNEMENT_ROLE_CODE
      );
      // Pas de besoin créé (incohérence transitoire) ou déjà complet (3/3,
      // voir ACCOMPAGNEMENT_REQUIRED_COUNT) : disparaît simplement, jamais
      // affiché "complet" (retour de Cindy du 04/11).
      if (!need || need.signups.length >= need.requiredCount) return null;
      if (seenTeamIds.has(e.team_id)) return null;
      seenTeamIds.add(e.team_id);
      const team = e.teams as unknown as { name: string | null } | null;
      return {
        eventId: e.id,
        needId: need.id,
        teamName: team?.name ?? "Équipe",
        startTime: e.start_time,
        eventType: e.event_type,
        endTime: e.end_time,
        salle: e.salle,
        location: e.location,
        signups: need.signups.map((s) => ({ id: s.id, name: s.playerName, mine: s.createdBy === user.id })),
      };
    })
    .filter((e): e is ClubHelperEvent => e !== null);

  return (
    <>
      <div className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
      {/* Retour de Cindy du 09/11 ("basculer le bandeau 'Cette semaine' dans
          le Tableau de bord, pas l'ajouter en plus") : ne vit plus ici,
          au-dessus des onglets Bureau/Coach/Famille (où il restait visible
          quel que soit l'onglet ouvert) -- chaque espace le rend désormais
          lui-même, dans son propre onglet "Tableau de bord" uniquement (voir
          headerWeekEvents/showHeaderWeekBanner, calculés plus haut et
          transmis à AdminView/CoachView/FamilyView). */}
      <ClubHelperBanner events={clubHelperEvents} />
      <TrainingsWindowProvider start={trainingsWindowStart} end={trainingsWindowEnd}>
        <DashboardTabs tabs={tabs} activeKey={activeTab} />
      </TrainingsWindowProvider>
      {tabs.length > 0 && (
        <HighlightPopup
          highlights={featuredHighlights}
          calendarSectionKey={activeTab === "admin" ? "home" : activeTab === "coach" ? "calendar" : "planning"}
        />
      )}

      {/* Cas normalement rare depuis que "Mon espace" couvre aussi un
          adulte inscrit sans enfant (voir le merge de playerRows plus
          haut) — reste un vrai cas possible : l'adresse utilisée à la
          connexion diffère de celle donnée à l'inscription. Message
          bienveillant, pas un mur : explique la cause la plus probable et
          donne un contact direct plutôt qu'un simple "demande au Bureau"
          sans piste ni lien. */}
      {tabs.length === 0 && onlyArchivedLinks && (
        <div className="rounded-2xl border border-zinc-100 bg-white p-5 text-sm text-zinc-600 shadow-sm">
          <p className="font-semibold text-zinc-900">Ton accès est suspendu.</p>
          <p className="mt-2">
            La fiche liée à ce compte n&apos;est plus active au club. Pour toute question, contacte le
            Bureau.
          </p>
          <a
            href={`mailto:${EMAIL_REPLY_TO}?subject=${encodeURIComponent("Mon accès UBAC")}`}
            className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-navy px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-navy-dark"
          >
            <Mail className="h-3.5 w-3.5 shrink-0" />
            Contacter le Bureau
          </a>
        </div>
      )}
      {tabs.length === 0 && !onlyArchivedLinks && (
        <div className="rounded-2xl border border-zinc-100 bg-white p-5 text-sm text-zinc-600 shadow-sm">
          <p className="font-semibold text-zinc-900">
            Ton espace n&apos;est pas encore relié à ton compte.
          </p>
          <p className="mt-2">
            C&apos;est généralement parce que l&apos;adresse email utilisée ici (
            <span className="font-medium text-zinc-800">{user.email}</span>)
            diffère de celle donnée lors de l&apos;inscription au club. Rien
            d&apos;inquiétant : relie-le toi-même ci-dessous, ou demande au
            Bureau.
          </p>
          <a
            href={`mailto:${EMAIL_REPLY_TO}?subject=${encodeURIComponent(
              "Mon espace UBAC n'est pas relié"
            )}&body=${encodeURIComponent(
              `Bonjour,\n\nMon compte (${user.email}) n'affiche aucun espace après connexion. Merci de le relier à ma fiche.\n\nMerci !`
            )}`}
            className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-navy px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-navy-dark"
          >
            <Mail className="h-3.5 w-3.5 shrink-0" />
            Contacter le Bureau
          </a>
          {/* Retour de Cindy du 12/11 : se relier soi-même avec la date
              de naissance du joueur (voir self-link-form.tsx). */}
          <SelfLinkForm />
        </div>
      )}
      </div>
    </>
  );
}
