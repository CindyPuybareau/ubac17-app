-- Audit complet du 02/12 (Cindy : "du 360°, du clic immédiat") : le motif
-- d'absence est saisi par la famille QUELQUES SECONDES APRÈS le clic
-- "Absent" (champ séparé, AbsenceReasonField). Le rafraîchissement temps
-- réel du coach partait sur le changement de rsvps, avant que le motif
-- n'existe -- le petit "i" du motif n'apparaissait chez le coach qu'au
-- rechargement suivant. Ajouté à la publication (et à WATCHED_TABLES,
-- realtime-sync.tsx). Aucune donnée touchée.

alter publication supabase_realtime add table public.rsvp_absence_reasons;
