"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

// Tables that any role (Bureau/Coach/Parent) can mutate and that another
// role needs to see reflected without pressing F5 — the "360°" sync rule.
const WATCHED_TABLES = [
  "events",
  "rsvps",
  "event_tasks",
  "event_carpool_offers",
  "event_carpool_reservations",
  "cotisations",
  "cotisation_payments",
  // Aides Pass Sport / ANCV et remboursements (retour de Cindy du 18/11).
  "cotisation_aids",
  "cotisation_refunds",
  "team_players",
  "team_coaches",
  "players",
  "team_pending_coaches",
  "club_administrators",
  // Ajoutées après l'audit du 360° : ces tables étaient écrites par l'app
  // sans être écoutées, donc leurs changements n'atteignaient les autres
  // rôles qu'après un F5.
  "teams", // création/renommage d'une équipe
  "parent_player", // rattachement d'un parent à son enfant (espace Famille)
  "profiles", // nom, téléphone, email d'un compte — colonnes de contact
  "collectes", // stages & événements payants
  "category_tariffs", // tarifs par catégorie
  // Besoins d'organisation (buvette, table de marque...) : déjà publiées
  // côté Supabase (20261012000000) mais jamais ajoutées ici — un "Je m'en
  // occupe" n'atteignait donc les autres onglets ouverts qu'après un F5
  // (trouvé lors de l'audit du 2026-08-20).
  "event_volunteer_needs",
  "event_volunteer_signups",
  "club_reports", // comptes rendus mairies/Bureau/coachs (audit du 01/09)
  "match_official_roles", // Organisation match à domicile (retour du 17/09)
  // Retour de Cindy du 16/10 ("Inventaire") : Bureau ET coachs modifient la
  // même liste -- cas typique de la règle 360° (contrairement à sponsors,
  // Bureau seul, jamais ajouté ici).
  "inventory_items",
  // Retour de Cindy du 28/10 ("dès que le Bureau marque payé, le coach et
  // le joueur/parent doivent le voir") : même famille que cotisations/
  // cotisation_payments juste au-dessus (Bureau seul écrit, Coach/Famille
  // doivent voir sans F5) -- oubliée ici jusqu'ici, même catégorie d'oubli
  // que event_volunteer_needs ci-dessus.
  "penalites",
  // Retour de Cindy du 10/11 ("Événements à la une") : Bureau seul écrit,
  // mais explicitement demandé en direct pour tout le monde (ex. une
  // affiche complète/supprimée doit disparaître du Tableau de bord sans
  // F5) -- contrairement à sponsors juste au-dessus, jamais ajoutée là.
  "featured_highlights",
  // Audit du 02/12 : le motif d'absence arrive APRÈS le clic "Absent"
  // (champ séparé) -- sans ça, le coach ne le voyait qu'au rechargement
  // suivant (migration 20261202120000).
  "rsvp_absence_reasons",
] as const;

// Mounted once at the dashboard root (src/app/dashboard/page.tsx) so it
// covers every role from a single place.
//
// Rafraîchissement espacé et décalé (check-up du 02/12, base redémarrée le
// 01/12 vers 20h puis saturée le 02/12 à 11h25, 13h25 et 13h55) : chaque
// modification faisait recharger le tableau de bord de TOUS les téléphones
// ouverts au même instant (~100 requêtes chacun) -- 111 réponses de
// présence en 20 minutes après une notification suffisaient à créer des
// vagues de rechargements simultanés. Désormais : au plus un
// rafraîchissement toutes les MIN_REFRESH_INTERVAL_MS par appareil (les
// modifications arrivées entre-temps sont regroupées dans le suivant), plus
// un petit décalage aléatoire pour que les appareils ne rechargent pas tous
// pile ensemble. Le 360° est conservé : chacun voit le changement, avec
// quelques secondes de délai au plus. Sa propre action reste instantanée
// (affichage optimiste des boutons, indépendant de ce composant).
const MIN_REFRESH_INTERVAL_MS = 10_000;
const FIRST_DELAY_MS = 800;
const MAX_JITTER_MS = 2_500;

export default function RealtimeSync() {
  const router = useRouter();
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRefreshAtRef = useRef(0);

  // Onglet en arrière-plan (autre onglet, appli minimisée, écran verrouillé) :
  // personne ne regarde, inutile de recalculer tout le tableau de bord côté
  // serveur à chaque modification faite ailleurs dans le club -- on note
  // juste qu'un rafraîchissement est dû, et on le fait UNE fois au retour.
  // Même principe que notification-bell.tsx (retour de Cindy du 19/09).
  const pendingWhileHiddenRef = useRef(false);

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase.channel("dashboard-sync");

    WATCHED_TABLES.forEach((table) => {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table },
        () => {
          if (document.visibilityState !== "visible") {
            pendingWhileHiddenRef.current = true;
            return;
          }
          // Déjà un rafraîchissement prévu : celui-ci l'englobera.
          if (timeoutRef.current) return;
          const sinceLast = Date.now() - lastRefreshAtRef.current;
          const delay =
            Math.max(FIRST_DELAY_MS, MIN_REFRESH_INTERVAL_MS - sinceLast) +
            Math.random() * MAX_JITTER_MS;
          timeoutRef.current = setTimeout(() => {
            timeoutRef.current = null;
            lastRefreshAtRef.current = Date.now();
            router.refresh();
          }, delay);
        }
      );
    });

    channel.subscribe();

    function onVisibilityChange() {
      if (document.visibilityState === "visible" && pendingWhileHiddenRef.current) {
        pendingWhileHiddenRef.current = false;
        lastRefreshAtRef.current = Date.now();
        router.refresh();
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      supabase.removeChannel(channel);
    };
  }, [router]);

  return null;
}
