-- Calendrier partagé en lecture seule (20/12) : code du lien
-- /calendrier/<code>. Vide = aucun lien actif (état de départ).
-- club_settings n'est lisible et modifiable que par le Bureau (RLS en place) :
-- aucune nouvelle règle, aucune donnée existante touchée.
alter table public.club_settings add column if not exists shared_calendar_code uuid;
