-- Retour de Cindy du 02/12 (capture d'un papa, "Le Noël de l'UBAC",
-- événement Tout le club) : "Réponse non enregistrée : new row violates
-- row-level security policy for table rsvps".
--
-- Cause : le bouton Présent/Absent fait un upsert (INSERT ... ON CONFLICT
-- DO UPDATE). Pour ce type d'écriture, Postgres exige que la ligne soit
-- AUSSI lisible par la personne (policies SELECT), pas seulement
-- autorisée en écriture (can_write_rsvp, qui inclut bien is_own_player).
-- Or la lecture d'une réponse n'était permise qu'au Bureau, au parent
-- relié, au coach de l'équipe de l'événement, et aux coéquipiers
-- (player_on_own_team) -- jamais à la personne elle-même quand sa fiche
-- n'est dans AUCUNE équipe (coach ou dirigeant avec une fiche
-- "z.Sénior", Bureau...). Sur un événement d'équipe ça passait par une
-- autre branche ; sur un événement Tout le club, aucune. Reproduit en
-- base avec le compte concerné (can_write_rsvp = vrai, upsert refusé).
--
-- Ajout seul (les policies SELECT s'additionnent) : chacun lit les
-- réponses de SA propre fiche. Rien n'est supprimé ni modifié.

create policy "select own player rsvps" on public.rsvps
for select
using (public.is_own_player(player_id));
