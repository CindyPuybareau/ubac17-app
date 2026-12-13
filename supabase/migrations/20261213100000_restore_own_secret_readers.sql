-- Audit du 13/12 : la migration 20261028010000_lock_down_profile_secrets.sql
-- n'a jamais été appliquée en base. L'appli appelle pourtant
-- my_calendar_token() et my_family_access_code() depuis : 404 à chaque
-- chargement, le bloc "Ajouter le calendrier à mon agenda" croyait qu'aucun
-- lien n'existait, et son bouton en régénérait un nouveau, cassant les agendas
-- déjà abonnés.
--
-- Ici UNIQUEMENT les deux fonctions de lecture, sans rien retirer ni modifier :
-- chacun ne lit que SES propres codes (where id = auth.uid()). La protection
-- des colonnes elles-mêmes fera l'objet d'une migration à part (déplacement
-- des codes dans une table dédiée) : le simple "revoke select (colonne)" de la
-- migration d'octobre serait sans effet, authenticated ayant le droit de
-- lecture sur toute la table.
create or replace function public.my_calendar_token()
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  select calendar_token from public.profiles where id = auth.uid();
$$;

create or replace function public.my_family_access_code()
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  select family_access_code from public.profiles where id = auth.uid();
$$;

revoke execute on function public.my_calendar_token() from public, anon;
revoke execute on function public.my_family_access_code() from public, anon;
grant execute on function public.my_calendar_token() to authenticated;
grant execute on function public.my_family_access_code() to authenticated;
