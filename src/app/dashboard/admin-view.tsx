import {
  Building2,
  CalendarDays,
  Camera,
  Coffee,
  Contact,
  Gavel,
  HandHeart,
  Handshake,
  LayoutDashboard,
  ListOrdered,
  LogOut,
  Megaphone,
  Package,
  ScrollText,
  Shield,
  Tag,
  Ticket,
  TrendingUp,
  Trophy,
  Users,
  Wallet,
  RefreshCw,
} from "lucide-react";
import DocumentsPanel from "@/components/club-documents";
import ClubReportsSection from "./club-reports-section";
import Cd17LigueSection from "./cd17-ligue-section";
import { BOUTIQUE_SALES_URL } from "./boutique";
import BoutiqueCard from "./boutique-card";
import ExcluSponsorCard from "./exclu-sponsor-card";
import {
  DESKTOP_HIGHLIGHTS_SPAN_CLASSES,
  DESKTOP_ROW_CLASSES,
  MOBILE_ACTION_ROW_CLASSES,
  MOBILE_HIGHLIGHTS_WRAPPER_CLASSES,
} from "./kpi-grid-classes";
import FeaturedHighlightsCard from "./featured-highlights-card";
import FeaturedHighlightsManager from "./featured-highlights-manager";
import SharedCalendarManager from "./shared-calendar-manager";
import type { FeaturedHighlight } from "@/lib/featured-highlights";
import TeamManager, { type Person, type TeamWithMembers } from "./team-manager";
import ImportInscriptions from "./import-inscriptions";
import ImportPlanning from "./import-planning";
import CotisationsManager from "./cotisations-manager";
import CalendarView from "./calendar-view";
import { listTeamsForOfficialMatches, listTeamTrombinoscopes, splitTeamName } from "@/lib/teams";
import MembersTable from "./members-table";
import UnlinkedAccountsPanel from "./unlinked-accounts-panel";
import TeamPhotosManager from "./team-photos-manager";
import { MatchSheetsLinkSetting } from "./match-sheets-context";
import type { UnlinkedAccount } from "@/lib/unlinked-accounts";
import AdminSidebar, { type AdminSection } from "./admin-sidebar";
import FfbbManager from "./ffbb-manager";
import SponsorsManager from "./sponsors-manager";
import InventoryManager from "./inventory-manager";
import BuvetteManager from "./buvette-manager";
import SponsorsDisplay from "./sponsors-display";
import BureauDashboard, { BureauKpiGrid } from "./bureau-dashboard";
import AutomationSettings, { type AutomationKey } from "./automation-settings";
import SpaceDashboardSummary from "./space-dashboard-summary";
import type { SpaceDashboardSummary as SpaceDashboardSummaryData } from "@/lib/space-dashboard";
import WeekStripBanner, { type WeekStripEvent } from "./week-strip-banner";
import type {
  AdminAccessProfile,
  AdminBuvette,
  AdminCategoryTariff,
  AdminCollecte,
  AdminCotisation,
  AdminInventoryItem,
  AdminMember,
  AdminFeaturedHighlight,
  AdminPenalite,
  AdminSponsor,
  AdminUpcomingEvent,
  ClubReport,
  MemberDetail,
  SponsorDisplay,
} from "./page";
import type { BirthdaySource } from "./birthdays";
import type { EventRoleType } from "./event-tasks";
import type { VolunteerNeed } from "./event-volunteer-needs";
import SeasonBilanPanel, { type BilanTeamRoster } from "./season-bilan-panel";
import type { SeasonGuestVolunteer, SeasonVolunteerTally } from "./season-bilan";

export default function AdminView({
  allowedBriques = null,
  teams,
  allProfiles,
  cotisations,
  collectes,
  categoryTariffs,
  upcomingEvents,
  contactPhoneByPlayerId,
  contactEmailByPlayerId,
  members,
  birthdayMembers,
  canonicalTeamRefs,
  sponsors,
  inventoryItems,
  sponsorDisplay,
  accessProfiles,
  unlinkedAccounts,
  penalites,
  buvette,
  automationSettings,
  eventRoles,
  volunteerNeedsByEventId,
  rsvpStatusByKey,
  seasonVolunteerTallyByPlayerId,
  seasonVolunteerGuestEntries,
  clubReports,
  dashboardSummary,
  ownPlayerId = null,
  trombinoscopeByTeamId,
  officialsTrombinoscopePath,
  headerWeekEvents,
  showHeaderWeekBanner,
  featuredHighlights,
  featuredHighlightsAdmin,
  featuredHighlightsEventOptions,
}: {
  // Profils d'accès sur-mesure (retour de Cindy du 05/09, étape 3) : null
  // pour un Bureau complet (comportement historique, inchangé) ; sinon, la
  // liste des briques cochées pour le profil de CE viewer -- le menu ci-
  // dessous se réduit en conséquence (voir filterSectionsForAccess plus
  // bas). Un compte sans aucun profil garde l'accès complet -- rien ne
  // change tant que personne n'a de profil assigné.
  allowedBriques?: string[] | null;
  teams: TeamWithMembers[];
  allProfiles: Person[];
  cotisations: AdminCotisation[];
  collectes: AdminCollecte[];
  categoryTariffs: AdminCategoryTariff[];
  upcomingEvents: AdminUpcomingEvent[];
  contactPhoneByPlayerId: Record<string, string>;
  contactEmailByPlayerId: Record<string, string>;
  members: AdminMember[];
  birthdayMembers: BirthdaySource[];
  canonicalTeamRefs: { id: string; name: string | null; category: string | null }[];
  sponsors: AdminSponsor[];
  // Retour de Cindy du 16/10 ("Inventaire") : matériel club, club entier,
  // modifiable par le Bureau ET les coachs -- voir inventory-manager.tsx.
  inventoryItems: AdminInventoryItem[];
  sponsorDisplay: SponsorDisplay[];
  accessProfiles: AdminAccessProfile[];
  // Audit des connexions du 12/11 : comptes créés mais reliés à aucune
  // fiche -- voir lib/unlinked-accounts.ts et unlinked-accounts-panel.tsx.
  unlinkedAccounts: UnlinkedAccount[];
  penalites: AdminPenalite[];
  // Retour de Cindy du 25/10 ("onglet Buvette dans Paiements") : recette
  // jour par jour (CB/Sumup + espèces) -- voir buvette-manager.tsx.
  buvette: AdminBuvette[];
  automationSettings: Record<AutomationKey, boolean>;
  // Catalogue des rôles d'organisation (buvette, table de marque...) et
  // besoins déjà définis par événement — pour créer/gérer les besoins en
  // bénévoles directement depuis la carte de l'événement.
  eventRoles: EventRoleType[];
  volunteerNeedsByEventId: Record<string, VolunteerNeed[]>;
  // "Bilan de la saison" (retour de Cindy du 24/09) : présences à plat
  // (event:player -> statut) et bénévolat cumulé par joueur, club entier.
  rsvpStatusByKey: Record<string, string>;
  seasonVolunteerTallyByPlayerId: Record<string, SeasonVolunteerTally>;
  // Bénévoles qui écrivent leur propre nom (ou choisis par le Bureau/Coach
  // sans compte club) -- retour de Cindy du 24/09, doivent apparaître dans
  // le même tableau.
  seasonVolunteerGuestEntries: SeasonGuestVolunteer[];
  clubReports: ClubReport[];
  // Retour de Cindy du 13/09 ("ce que tu mettrais dans le tableau de
  // bord") : résumé club entier (space-dashboard.ts, teamIds null) --
  // jamais scopé à une équipe côté Bureau.
  dashboardSummary: SpaceDashboardSummaryData;
  // Retour de Cindy du 16/09 ("Réunion Bureau") : transmis tel quel à
  // BureauDashboard/CalendarView pour le présent/absent en propre nom sur
  // une Réunion.
  ownPlayerId?: string | null;
  // Retour de Cindy du 05/10 ("trombinoscope... accès facile pour chaque
  // match officiel") : chemin déjà résolu par équipe (mère ou héritée
  // d'une mère, voir page.tsx/adminTrombinoscopeByTeamId) -- transmis tel
  // quel à CalendarView pour le lien sur la carte de match, seulement sur
  // les onglets dédiés aux matchs officiels (pas le Calendrier général,
  // mélangé entraînements/amicaux).
  trombinoscopeByTeamId?: Record<string, string | null>;
  // Retour de Cindy du 08/10 ("trombinoscope officiels... concerne les
  // parents, les coachs et le bureau") : un seul chemin, club entier --
  // transmis à DocumentsPanel ("Documents", où le Bureau l'envoie) et à
  // CalendarView (bouton sur la carte de match, bandeau "Organisation
  // match à domicile").
  officialsTrombinoscopePath?: string | null;
  // Retour de Cindy du 09/11 ("basculer le bandeau 'Cette semaine' dans le
  // Tableau de bord, pas l'ajouter en plus") : vivait au-dessus des 3
  // onglets Bureau/Coach/Famille (page.tsx), visible quel que soit l'onglet
  // ouvert -- rendu désormais ici, uniquement dans l'onglet "Tableau de
  // bord". Données et condition d'affichage inchangées (même calcul
  // qu'avant, juste déplacé), voir page.tsx.
  headerWeekEvents: WeekStripEvent[];
  showHeaderWeekBanner: boolean;
  // Retour de Cindy du 10/11 ("Événements à la une") : club entier, actives
  // seulement -- carte Tableau de bord, à côté de BoutiqueCard.
  featuredHighlights: FeaturedHighlight[];
  // Liste complète (actives + expirées) + options d'événements à
  // rattacher, pour l'écran de gestion (Vie du club → Événements à la
  // une, Bureau uniquement).
  featuredHighlightsAdmin: AdminFeaturedHighlight[];
  featuredHighlightsEventOptions: AdminUpcomingEvent[];
}) {
  const teamRefs = teams.map((t) => ({
    id: t.id,
    name: t.name,
    category: t.category,
  }));

  // Retour de Cindy du 16/10 ("chaque équipe... directement dans
  // Documents") : catalogue complet club entier -- le Bureau voit tous les
  // trombinoscopes équipe envoyés, pas seulement ceux d'une équipe
  // particulière. canonicalTeamRefs sert à la fois de "équipes à montrer"
  // ET de "catalogue complet" (nécessaire à listTeamTrombinoscopes pour
  // retrouver le nom d'une équipe mère).
  const teamTrombinoscopes = listTeamTrombinoscopes(
    canonicalTeamRefs,
    canonicalTeamRefs,
    trombinoscopeByTeamId ?? {}
  );

  // "Bilan de la saison" (retour de Cindy du 24/09, refonte "Organisation &
  // Bilan") : club entier -- contrairement à côté Coach (season-bilan-
  // panel.tsx via coach-view.tsx), aucun filtre "coach/joueur" ici, toutes
  // les équipes du club. Dérivé de `teams`, déjà chargé pour l'onglet
  // Équipes -- aucune requête de plus.
  const bilanTeams: BilanTeamRoster[] = teams.map((t) => ({
    team: { id: t.id, name: t.name, category: t.category },
    roster: t.players,
  }));

  // Retour de Cindy du 21/09 ("Matchs officiels" côté Bureau, scroller un
  // tas de matchs mélangés n'est pas pratique) : onglets cliquables (une
  // équipe à la fois, comme côté Coach) au lieu du menu déroulant à cases
  // à cocher -- et les équipes mères (U13M, U18M, Séniors M...) qui ne
  // joueront jamais elles-mêmes sont retirées de la liste (voir
  // listTeamsForOfficialMatches, lib/teams.ts). Limité à "Matchs
  // officiels" seulement (voir plus bas) : "Résultats" garde le
  // dropdown/teamRefs habituels, pas demandé ici.
  // Retour de Cindy du 21/09 : ordre par ancienneté plutôt que l'ordre
  // d'apparition habituel (sortTeamsByGroup) -- Séniors d'abord, puis U18,
  // U15, U13, U11, U9, Babys, et Loisirs tout à la fin. Propre à cette
  // liste (Bureau, Matchs officiels) : sortTeamsByGroup garde son
  // comportement habituel partout ailleurs.
  function seniorityBucket(label: string): number {
    const upper = label
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toUpperCase();
    if (/SENIOR/.test(upper)) return 0;
    const youth = upper.match(/^U(\d{1,2})/);
    if (youth) {
      const age = Number(youth[1]);
      if (age >= 18) return 1;
      if (age >= 15) return 2;
      if (age >= 13) return 3;
      if (age >= 11) return 4;
      return 5; // U9 et en-dessous
    }
    if (/BABY/.test(upper)) return 6;
    if (/LOISIR/.test(upper)) return 7;
    return 8;
  }
  const teamRefsForOfficialMatches = listTeamsForOfficialMatches(teamRefs).sort((a, b) => {
    const labelA = a.name ?? a.category ?? "";
    const labelB = b.name ?? b.category ?? "";
    const bucketDiff = seniorityBucket(labelA) - seniorityBucket(labelB);
    if (bucketDiff !== 0) return bucketDiff;
    return splitTeamName(labelA).rank - splitTeamName(labelB).rank;
  });

  // Retour d'audit du 28/08 : un événement ciblant plusieurs équipes
  // précises (targetTeamIds) n'a pas de teamId — il n'apparaissait dans
  // "Prochains rendez-vous" d'AUCUNE des équipes qu'il vise pourtant
  // nommément.
  const eventsByTeamId: Record<string, AdminUpcomingEvent[]> = {};
  upcomingEvents.forEach((e) => {
    if (e.teamId) {
      (eventsByTeamId[e.teamId] ??= []).push(e);
    } else {
      e.targetTeamIds?.forEach((id) => {
        (eventsByTeamId[id] ??= []).push(e);
      });
    }
  });

  // AdminMember est un MemberDetail (+ des champs propres au Bureau) : pas
  // besoin d'une requête séparée, ce même tableau ré-indexé par id sert de
  // memberDetailsByPlayerId pour "Affecter à une autre équipe" dans
  // l'onglet Équipes (voir team-card.tsx) — même donnée déjà chargée pour
  // la table Membres.
  const memberDetailsByPlayerId: Record<string, MemberDetail> = Object.fromEntries(
    members.map((m) => [m.id, m])
  );
  // Retour de Cindy du 29/08 (Basile LAMOURET, coach sans numéro/email/
  // statut alors que sa fiche membre les a) : team-card.tsx cherche les
  // coachs par l'id de leur COMPTE (team_coaches.coach_id), jamais par
  // celui de leur fiche joueur — sans cette deuxième clé, un coach qui a
  // aussi une fiche Membre (ex. Basile, joueur Séniors 1) ne la retrouvait
  // jamais depuis sa ligne de coach. Même correctif déjà en place côté
  // Coach (page.tsx, coachMemberDetailsByPlayerId) — jamais répercuté ici.
  members.forEach((m) => {
    if (m.profileId) memberDetailsByPlayerId[m.profileId] = m;
  });

  // Profils d'accès sur-mesure (étape 3) : isRestricted distingue "Bureau
  // complet" (allowedBriques === null, comportement historique) d'un
  // profil sur-mesure ; has(brique) répond toujours "oui" dans le premier
  // cas. Tout ce qui n'est PAS dans la liste blanche de la migration
  // 20261031130000/20261031140000 (Paiements exclu volontairement,
  // "attribuer un accès" idem, et par la même logique FFBB/WhatsApp/
  // Documents/Boutique/import Excel qui n'y figurent pas non plus) reste
  // Bureau complet uniquement -- voir filterSectionsForAccess plus bas.
  const isRestricted = allowedBriques !== null;
  const has = (brique: string) => !isRestricted || allowedBriques!.includes(brique);

  const iconClass = "h-4 w-4 shrink-0";
  const sections: AdminSection[] = [
    {
      // Retour de Cindy du 13/09 ("le tableau de bord doit être le premier
      // onglet partout") : premier dans le MENU (listé avant Calendrier) --
      // mais l'app continue de s'OUVRIR sur Calendrier (retour de Cindy du
      // 13/09, "tableau de bord en position une mais ouverture sur
      // l'onglet 2 calendrier") : voir defaultActiveKey="home" passé à
      // AdminSidebar plus bas, deux réglages désormais distincts.
      key: "dashboard",
      label: "Tableau de bord",
      icon: <LayoutDashboard className={iconClass} />,
      content: (
        <div className="flex flex-col gap-4">
          {/* Retour du Bureau (08/11, relayé par Cindy) : "toujours en
              premier, visible au clic sur Tableau de bord" -- déplacées
              depuis l'onglet "Calendrier" (BureauDashboard), avant même le
              résumé club entier ci-dessous. */}
          <BureauKpiGrid
            cotisations={cotisations}
            members={members}
            penalites={penalites}
            buvette={buvette}
          />
          {/* Retour de Cindy du 11/11 ("boutique et sponsor en dessous [l'un
              de l'autre] et à côté de ces 2 cartes le diaporama, pour ne
              pas qu'il y ait un gros vide à droite de l'écran" + "même
              taille que les KPI plus haut en largeur") :
              - Téléphone : Boutique/Exclu sponsor côte à côte pleine
                largeur (comme avant), diaporama en dessous, sa propre
                rangée pleine largeur -- inchangé.
              - À partir de sm (tablette/PC) : Boutique/Exclu sponsor
                EMPILÉS dans une seule cellule large comme UNE carte KPI
                (même grille que KPI_GRID_CLASSES), le diaporama occupe
                tout le reste de la rangée -- jamais de grand vide à
                droite. Même structure reprise dans coach-view.tsx/
                family-view.tsx. Voir kpi-grid-classes.ts pour le détail. */}
          <div className={MOBILE_ACTION_ROW_CLASSES}>
            <BoutiqueCard salesUrl={BOUTIQUE_SALES_URL} />
            <ExcluSponsorCard sponsors={sponsorDisplay} />
          </div>
          <div className={MOBILE_HIGHLIGHTS_WRAPPER_CLASSES}>
            <FeaturedHighlightsCard highlights={featuredHighlights} calendarSectionKey="home" />
          </div>
          <div className={DESKTOP_ROW_CLASSES}>
            {/* Retour de Cindy du 11/11 ("boutique/sponsor s'agrandissent
                pour être toujours à hauteur du diaporama") : h-full (la
                grille étire déjà cette colonne à la hauteur du
                diaporama, align-items stretch par défaut) + flex-1 sur
                chaque carte pour qu'elles se partagent cette hauteur à
                parts égales, au lieu de ne remplir que leur contenu --
                BoutiqueCard/ExcluSponsorCard ont elles-mêmes h-full
                (voir ces fichiers), donc grandissent pour de vrai. */}
            <div className="flex h-full flex-col gap-3">
              <div className="flex-1">
                <BoutiqueCard salesUrl={BOUTIQUE_SALES_URL} />
              </div>
              <div className="flex-1">
                <ExcluSponsorCard sponsors={sponsorDisplay} />
              </div>
            </div>
            <div className={DESKTOP_HIGHLIGHTS_SPAN_CLASSES}>
              <FeaturedHighlightsCard highlights={featuredHighlights} calendarSectionKey="home" />
            </div>
          </div>
          {/* Retour de Cindy du 09/11 ("basculer le bandeau 'Cette semaine'
              dans le Tableau de bord, pas l'ajouter en plus") : même
              bandeau, même habillage que lorsqu'il vivait au-dessus des
              onglets (texte blanc/jaune conçu pour un fond marine, repris
              ici à l'identique) -- visible seulement ici désormais. */}
          {showHeaderWeekBanner && (
            <div className="rounded-2xl bg-gradient-to-br from-navy via-navy to-navy-dark px-4 py-4 shadow-md sm:px-6 sm:py-5">
              <WeekStripBanner events={headerWeekEvents} />
            </div>
          )}

          {/* Retour de Cindy du 13/09 : résumé club entier, en premier --
              c'est désormais le vrai contenu de cet onglet, "Envois
              automatiques" reste en dessous, secondaire. */}
          <SpaceDashboardSummary summary={dashboardSummary} canManagePhoto={false} showPhoto={false} />

          <AutomationSettings settings={automationSettings} />
        </div>
      ),
    },
    {
      // Résumé (chiffres clés, prochain événement, alertes) vit maintenant
      // dans "Tableau de bord" ci-dessus -- cet onglet ne porte plus que le
      // planning complet. Reste l'onglet d'ouverture par défaut malgré sa
      // position 2 dans ce tableau (voir defaultActiveKey plus bas).
      key: "home",
      // Retour du Bureau (09/11, relayé par Cindy) : "Calendrier général",
      // cohérent avec Coach/Famille, pour lever toute ambiguïté avec le
      // bandeau "Cette semaine" désormais aussi présent dans le Tableau de
      // bord (voir plus haut).
      label: "Calendrier général",
      icon: <CalendarDays className={iconClass} />,
      content: (
        <div className="flex flex-col gap-4">
          <BureauDashboard
            members={members}
            events={upcomingEvents}
            createTeams={teamRefs}
            birthdayMembers={birthdayMembers}
            eventRoles={eventRoles}
            volunteerNeedsByEventId={volunteerNeedsByEventId}
            sponsors={sponsors}
            ownPlayerId={ownPlayerId}
            rsvpStatusByKey={rsvpStatusByKey}
          />
          <SponsorsDisplay sponsors={sponsorDisplay} />
        </div>
      ),
    },
    {
      key: "members",
      label: "Membres",
      icon: <Contact className={iconClass} />,
      content: (
        <div className="flex flex-col gap-4">
          <UnlinkedAccountsPanel accounts={unlinkedAccounts} members={members} />
          <MembersTable members={members} teams={canonicalTeamRefs} accessProfiles={accessProfiles} />
        </div>
      ),
    },
    {
      key: "teams",
      label: "Équipes",
      icon: <Users className={iconClass} />,
      content: (
        <TeamManager
          teams={teams}
          allProfiles={allProfiles}
          eventsByTeamId={eventsByTeamId}
          contactPhoneByPlayerId={contactPhoneByPlayerId}
          contactEmailByPlayerId={contactEmailByPlayerId}
          memberDetailsByPlayerId={memberDetailsByPlayerId}
          clubTeams={canonicalTeamRefs}
        />
      ),
    },
    {
      // "Bilan de la saison" (retour de Cindy du 24/09) : nouveauté côté
      // Bureau -- rien de comparable n'existait jusqu'ici (l'ancien
      // "Organisation & Bilan" du Coach reposait sur un catalogue de rôles
      // archivé, jamais dupliqué ici). Club entier, même composant que
      // côté Coach (season-bilan-panel.tsx) -- voir bilanTeams plus haut.
      key: "season-bilan",
      label: "Bilan de la saison",
      icon: <ListOrdered className={iconClass} />,
      content: null,
      children: [
        {
          key: "season-bilan-joueurs",
          label: "Joueurs",
          icon: <Trophy className={iconClass} />,
          content: (
            <SeasonBilanPanel
              teams={bilanTeams}
              events={upcomingEvents}
              rsvpStatusByKey={rsvpStatusByKey}
              volunteerTallyByPlayerId={seasonVolunteerTallyByPlayerId}
              volunteerGuestEntries={seasonVolunteerGuestEntries}
              forcedTab="joueurs"
            />
          ),
        },
        {
          key: "season-bilan-benevoles",
          label: "Bénévoles",
          icon: <HandHeart className={iconClass} />,
          content: (
            <SeasonBilanPanel
              teams={bilanTeams}
              events={upcomingEvents}
              rsvpStatusByKey={rsvpStatusByKey}
              volunteerTallyByPlayerId={seasonVolunteerTallyByPlayerId}
              volunteerGuestEntries={seasonVolunteerGuestEntries}
              forcedTab="benevoles"
            />
          ),
        },
      ],
    },
    {
      // Sous-menu (retour de Cindy du 2026-08-22) : "cotisations et
      // licences" / "évenements payants" / "pénalités". La section
      // parente n'a plus de contenu propre, elle ne fait plus que
      // déplier/replier — chaque enfant verrouille CotisationsManager sur
      // son propre onglet interne (voir forcedTab). Renommé "Paiements"
      // (retour de Cindy du 29/08, menu Bureau à simplifier) : "Cotisations"
      // se répétait avec son propre premier sous-onglet "Cotisations &
      // Licences", et le groupe couvre plus large (pénalités aussi). key
      // inchangée pour ne pas casser un lien profond "?section=cotisations"
      // déjà partagé.
      key: "cotisations",
      label: "Paiements",
      icon: <Wallet className={iconClass} />,
      content: null,
      children: [
        {
          key: "cotisations-licences",
          label: "Cotisations & Licences",
          icon: <Tag className={iconClass} />,
          content: (
            <CotisationsManager
              cotisations={cotisations}
              collectes={collectes}
              members={members}
              categoryTariffs={categoryTariffs}
              canonicalTeamRefs={canonicalTeamRefs}
              penalites={penalites}
              forcedTab="cotisations"
            />
          ),
        },
        {
          key: "cotisations-evenements",
          label: "Événements payants",
          icon: <Ticket className={iconClass} />,
          content: (
            <CotisationsManager
              cotisations={cotisations}
              collectes={collectes}
              members={members}
              categoryTariffs={categoryTariffs}
              canonicalTeamRefs={canonicalTeamRefs}
              penalites={penalites}
              forcedTab="collectes"
            />
          ),
        },
        {
          key: "cotisations-penalites",
          label: "Pénalités",
          icon: <Gavel className={iconClass} />,
          content: (
            <CotisationsManager
              cotisations={cotisations}
              collectes={collectes}
              members={members}
              categoryTariffs={categoryTariffs}
              canonicalTeamRefs={canonicalTeamRefs}
              penalites={penalites}
              forcedTab="penalites"
            />
          ),
        },
        {
          // Retour de Cindy du 25/10 ("ajouter un onglet Buvette dans
          // Paiements, pour que le comptable puisse saisir tel jour : X €
          // en CB/Sumup, X € en espèces") : suivi indépendant des
          // cotisations/collectes/pénalités ci-dessus, jamais besoin de
          // passer par CotisationsManager -- même patron que "Sponsors",
          // enfant autonome du groupe voisin "Vie du club".
          key: "cotisations-buvette",
          label: "Buvette",
          icon: <Coffee className={iconClass} />,
          content: <BuvetteManager buvette={buvette} />,
        },
      ],
    },
    // Retour de Cindy du 10/09 ("fusionner Événements dans Calendrier >
    // Liste, sur les 3 espaces") : l'onglet "Événements" qui vivait ici est
    // retiré. Il faisait exactement doublon avec "Calendrier" ci-dessus
    // (même CalendarView, même carte d'événement renderEventCard, même
    // filtre par type ET par équipe déjà présents sur "Calendrier" via
    // BureauDashboard/DeferredCalendar, resultsTeamSelector="dropdown") --
    // rien à migrer ici, tout y était déjà.
    {
      // Retour de Cindy du 2026-08-22 : "Matchs officiels" / "Résultats"
      // formaient un sous-menu (comme Cotisations) au lieu d'un bouton
      // interne sur la page. Retour de Cindy du 29/10 ("Résultats n'a
      // plus d'intérêt") : "Résultats" retiré -- ce groupe garde ses deux
      // autres enfants ("Championnat", "FFBB"). Retour de Cindy du 09/11
      // ("ça me gêne d'avoir juste 'Matchs' dans le menu") : "Matchs
      // officiels", pour rester explicite même en groupe parent replié.
      key: "matches",
      label: "Matchs officiels",
      icon: <Shield className={iconClass} />,
      content: null,
      children: [
        {
          key: "matches-official",
          // Retour du Bureau (09/11, relayé par Cindy) : "Championnat",
          // cohérent avec Coach/Famille.
          label: "Championnat",
          icon: <Shield className={iconClass} />,
          content: (
            <CalendarView
              events={upcomingEvents}
              createTeams={teamRefs}
              allowClubWide
              forcedView="officialMatches"
              resultsTeams={teamRefsForOfficialMatches}
              eventRoles={eventRoles}
              volunteerNeedsByEventId={volunteerNeedsByEventId}
            />
          ),
        },
        {
          // Retour de Cindy du 10/09 : déplacé depuis "Vie du club" (en
          // dernier ici) — les imports FFBB concernent les matchs/résultats
          // officiels, plus proche de ce sous-menu que des outils annexes
          // (Sponsors/Documents...).
          key: "ffbb",
          label: "FFBB",
          icon: <RefreshCw className={iconClass} />,
          content: (
            <div className="flex flex-col gap-4">
              {/* Retour de Cindy du 21/09 ("même chose dans l'onglet FFBB") :
                  même filtre que Matchs officiels -- une mère (U13M, U18M,
                  Séniors M...) n'a jamais de lien FFBB à gérer, elle ne
                  joue jamais elle-même. */}
              <MatchSheetsLinkSetting />
              <FfbbManager teams={listTeamsForOfficialMatches(teams)} />
              <ImportInscriptions />
              <ImportPlanning existingTeams={teamRefs} />
            </div>
          ),
        },
      ],
    },
    {
      // Regroupement (retour de Cindy du 29/08, menu Bureau à simplifier) :
      // ces onglets sont des ressources/outils annexes consultés
      // ponctuellement, pas des outils du quotidien comme Membres/Équipes/
      // Paiements — les sortir du premier niveau simplifie le menu Bureau.
      key: "club-life",
      label: "Vie du club",
      icon: <Building2 className={iconClass} />,
      content: null,
      children: [
        {
          key: "sponsors",
          label: "Sponsors",
          icon: <Handshake className={iconClass} />,
          content: <SponsorsManager sponsors={sponsors} />,
        },
        {
          // Retour de Cindy du 10/11 ("Événements à la une") : Bureau
          // uniquement (jamais dans coach-view.tsx, qui n'a que Documents
          // dans "Vie du club" -- même restriction que Sponsors).
          key: "featured-highlights",
          label: "Événements à la une",
          icon: <Megaphone className={iconClass} />,
          content: (
            <FeaturedHighlightsManager
              highlights={featuredHighlightsAdmin}
              eventOptions={featuredHighlightsEventOptions}
            />
          ),
        },
        {
          // Retour de Cindy du 12/11 (option A) : l'envoi des photos
          // d'équipe quitte le tableau de bord Bureau pour cet écran dédié.
          key: "team-photos",
          label: "Photos d'équipe",
          icon: <Camera className={iconClass} />,
          content: (
            <TeamPhotosManager
              teams={teams.map((t) => ({ id: t.id, name: t.name, category: t.category, photoUrl: t.photoUrl ?? null }))}
            />
          ),
        },
        {
          // Retour de Cindy du 25/08 : le Bureau voit les 3 documents
          // (comme partout ailleurs dans l'app, le Bureau a une vision à
          // 100%) — voir club-documents.tsx pour le contenu et la
          // répartition par rôle.
          key: "documents",
          label: "Documents",
          icon: <ScrollText className={iconClass} />,
          content: (
            <div className="flex flex-col gap-4">
              {/* Chartes, CD17/Ligue et l'import Excel juste au-dessus ne
                  figurent pas dans la liste blanche des briques (étape 3,
                  05/09) — comme Paiements/"attribuer un accès", ils restent
                  strictement Bureau complet, jamais cochables pour un
                  profil sur-mesure. */}
              {!isRestricted && (
                <DocumentsPanel
                  documentIds={["charte-joueur", "charte-parent", "reglement-interieur"]}
                  officialsTrombinoscopePath={officialsTrombinoscopePath ?? null}
                  canManageOfficialsTrombinoscope
                  teamTrombinoscopes={teamTrombinoscopes}
                />
              )}
              {/* Comptes rendus (retour de Cindy du 2026-09-01) : texte
                  simple rédigé dans l'appli, jamais un fichier déposé pour
                  ces trois catégories — voir club-reports-section.tsx.
                  isAdmin={true} : le Bureau peut tout modifier/supprimer,
                  y compris les comptes rendus des coachs — RLS
                  (is_club_admin()) l'autorise déjà côté base. Chacun des
                  trois n'apparaît que si la brique correspondante est
                  cochée pour ce profil (étape 3, 05/09). */}
              {has("compte_rendu_mairies") && (
                <ClubReportsSection
                  category="MAIRIE"
                  title="Comptes rendus mairies"
                  emptyLabel="Aucun compte rendu de réunion avec une mairie pour le moment."
                  canCreate
                  canUpload
                  isAdmin
                  reports={clubReports}
                />
              )}
              {has("compte_rendu_bureau") && (
                <ClubReportsSection
                  category="BUREAU"
                  title="Comptes rendus bureau"
                  emptyLabel="Aucun compte rendu de réunion du Bureau pour le moment."
                  canCreate
                  canUpload
                  isAdmin
                  reports={clubReports}
                />
              )}
              {/* Retour de Cindy du 2026-09-01 ("ce n'est pas ce que j'ai
                  demandé") : le Bureau voit AUSSI les comptes rendus des
                  coachs (jamais n'en rédige depuis cet écran, canCreate
                  false) — showAuthor pour savoir qui a écrit quoi, plusieurs
                  coachs partageant cette même liste. */}
              {has("compte_rendu_coachs") && (
                <ClubReportsSection
                  category="COACH"
                  title="Comptes rendus des coachs"
                  emptyLabel="Aucun compte rendu de coach pour le moment."
                  canCreate={false}
                  isAdmin
                  showAuthor
                  reports={clubReports}
                />
              )}
              {/* CD17/Ligue (retour de Cindy du 2026-09-01, construit en
                  dernier comme convenu) : un vrai fichier reçu de
                  l'extérieur, déposé uniquement par le Bureau, verrouillé
                  pour toujours dès le dépôt — voir cd17-ligue-section.tsx. */}
              {!isRestricted && <Cd17LigueSection canUpload reports={clubReports} />}
            </div>
          ),
        },
        {
          // Retour de Cindy du 16/10 ("Inventaire") : matériel club libre
          // (nom + quantité), visible et modifiable par le Bureau ET les
          // coachs (voir coach-view.tsx, même enfant) -- jamais rattaché à
          // une équipe précise, donc hors de la liste blanche des briques
          // (étape 3, 05/09), comme Paiements/Documents ci-dessus : Bureau
          // complet uniquement côté profils d'accès restreints.
          key: "inventaire",
          label: "Inventaire",
          icon: <Package className={iconClass} />,
          content: <InventoryManager items={inventoryItems} />,
        },
        {
          // Retour du Bureau (09/11, relayé par Cindy) : "Boutique en
          // ligne" (vitrine publique) quitte ce sous-menu -- elle vit
          // désormais en carte dans l'onglet "Tableau de bord" (voir
          // BoutiqueCard). Il ne restait plus qu'un seul enfant
          // ("Suivi des ventes", espace commerçant réservé au Bureau :
          // identifiant/mot de passe personnels de Cindy, jamais stockés
          // ni vus par l'appli) -- aplati ici en item direct plutôt que
          // garder un sous-menu à une seule entrée (même principe que
          // "Résultats" retiré de "Matchs" le 29/10). key inchangée
          // ("boutique") pour ne pas casser un lien profond
          // "?section=boutique" déjà partagé.
          key: "boutique",
          label: "Suivi des ventes",
          icon: <TrendingUp className={iconClass} />,
          content: null,
          href: BOUTIQUE_SALES_URL,
        },
        {
          // Retour de Cindy du 20/12, en dernier : calendrier en lecture seule pour les
          // personnes extérieures au club (lib/shared-calendar.ts).
          key: "shared-calendar",
          label: "Calendrier partagé",
          icon: <CalendarDays className={iconClass} />,
          content: <SharedCalendarManager />,
        },
      ],
    },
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

  // Réduit le menu aux seules briques cochées pour ce profil (étape 3,
  // 05/09) — sans effet tant que allowedBriques est null (Bureau complet,
  // comportement historique). Fail-closed par défaut : une clé de section
  // absente de ce tableau (ex. une future section pas encore classée) est
  // masquée plutôt que montrée par erreur — seul "logout" est explicitement
  // toujours visible. "documents" est géré à part : sa liste `children`
  // reste vide (feuille, pas un groupe), et son contenu est déjà réduit
  // aux briques comptes-rendus autorisées juste au-dessus (has(...) sur
  // chaque <ClubReportsSection>) ; ici on décide seulement si l'onglet
  // lui-même mérite d'apparaître dans le menu.
  // Retour de Cindy du 10/09 (fusion Calendrier/Événements) : "home"
  // accepte maintenant "calendrier" OU l'ancienne brique "evenements" --
  // un profil qui n'avait QUE "evenements" coché (jamais "calendrier")
  // gardait, avant ce correctif, l'accès à l'ancien onglet "Événements" ;
  // depuis la fusion, cet onglet n'existe plus et son accès se jouait
  // désormais uniquement sur "calendrier", lui coupant l'accès au
  // Calendrier fusionné sans qu'il ait rien changé de son côté. "dashboard"
  // (Tableau de bord, nouvelle brique "tableau_de_bord") ; "events" retiré
  // (la section elle-même n'existe plus, voir plus haut).
  const REQUIRED_BRIQUE: Record<string, string | string[]> = {
    // Retour de Cindy du 06/09 ("ajouter le calendrier aussi, il est
    // important") : "home" est le premier onglet du Bureau, littéralement
    // intitulé "Calendrier" (résumé + calendrier complet).
    home: ["calendrier", "evenements"],
    dashboard: "tableau_de_bord",
    members: "membres",
    teams: "equipes",
    "cotisations-licences": "cotisations",
    "cotisations-evenements": "cotisations",
    "cotisations-penalites": "penalites",
    // Retour de Cindy du 25/10 : réutilise la brique "cotisations" déjà
    // partagée par cotisations-licences/cotisations-evenements plutôt
    // qu'une brique dédiée -- pas demandé, à séparer plus tard si besoin.
    "cotisations-buvette": "cotisations",
    "matches-official": "matchs_resultats",
    sponsors: "sponsors",
    // Photos d'équipe (12/11) : même brique que l'onglet Équipes.
    "team-photos": "equipes",
  };
  const documentsVisible =
    !isRestricted ||
    has("compte_rendu_mairies") ||
    has("compte_rendu_bureau") ||
    has("compte_rendu_coachs");

  function filterSectionsForAccess(list: AdminSection[]): AdminSection[] {
    if (!isRestricted) return list;
    return list.flatMap((section): AdminSection[] => {
      if (section.key === "logout") return [section];
      if (section.key === "documents") return documentsVisible ? [section] : [];
      if (section.children) {
        const filteredChildren = filterSectionsForAccess(section.children);
        return filteredChildren.length > 0 ? [{ ...section, children: filteredChildren }] : [];
      }
      const required = REQUIRED_BRIQUE[section.key];
      // FFBB, WhatsApp et Boutique n'ont volontairement aucune entrée ici :
      // jamais dans la liste blanche, donc jamais accessibles à un profil
      // restreint (même logique que Paiements/"attribuer un accès"). "home"
      // (Calendrier), lui, y figure depuis le 06/09 (brique "calendrier").
      if (!required) return [];
      const requiredList = Array.isArray(required) ? required : [required];
      return requiredList.some((brique) => has(brique)) ? [section] : [];
    });
  }

  let visibleSections = filterSectionsForAccess(sections);
  // Filet de sécurité : un profil sur-mesure assigné sans aucune brique
  // cochée (oubli lors de sa création) ne laisserait sinon que
  // "Déconnexion" dans le menu, avec une zone de contenu vide et rien pour
  // expliquer pourquoi — plutôt qu'un écran silencieux, un message clair
  // pointant vers le Bureau.
  if (isRestricted && !visibleSections.some((s) => s.key !== "logout")) {
    visibleSections = [
      {
        key: "no-access",
        label: "Accès",
        icon: <Shield className={iconClass} />,
        content: (
          <p className="rounded-2xl border border-zinc-100 bg-white p-4 text-sm text-zinc-500">
            Aucune brique n&apos;est encore cochée pour ton profil d&apos;accès. Demande au
            Bureau d&apos;en activer au moins une (Vie du club → Profils d&apos;accès).
          </p>
        ),
      },
      ...visibleSections,
    ];
  }

  // Retour de Cindy du 12/09 : le badge de rôle ("Secrétaire", "Trésorier /
  // Vice-trésorier"...) vit désormais au-dessus des onglets Bureau/Mon
  // équipe (voir DashboardTabs, page.tsx) -- il reste valable quel que soit
  // l'onglet sélectionné, ce n'est plus une info propre à cet espace-ci.
  return <AdminSidebar sections={visibleSections} defaultActiveKey="home" />;
}
