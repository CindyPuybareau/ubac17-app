-- Retour de Cindy du 07/12 : un match "Exempt" (FFBB) = l'équipe ne joue pas.
-- "Il ne se passe rien finalement" : ni besoins, ni score, ni présences, ni
-- rappels. Traité comme un événement annulé (cancelled_at), circuit que les
-- rappels, alertes et statistiques de saison excluent déjà ; l'affichage, lui,
-- se fait par une carte neutre à part (exempt-card.tsx), jamais "Annulé".
--
-- Aucune suppression (CLAUDE.md règle 1) : présences, besoins et inscriptions
-- déjà saisis restent en base et réapparaissent si la FFBB remplace un jour
-- "Exempt" par un vrai adversaire.

-- Même règle que isExemptMatch (src/lib/match-display.ts) : titre ENTIER,
-- match officiel seulement. Garder les deux identiques.
create or replace function public.is_exempt_match(p_event_type text, p_title text)
returns boolean
language sql
immutable
set search_path to 'public'
as $$
  select coalesce(p_event_type = 'MATCH' and p_title ~* '^\s*(vs|@)?\s*exempte?\s*$', false);
$$;

create or replace function public.mark_exempt_match()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if public.is_exempt_match(new.event_type, new.title) then
    if new.cancelled_at is null then
      new.cancelled_at := now();
      new.cancelled_reason := 'Exempt : pas de match';
    end if;
  elsif tg_op = 'UPDATE'
    and public.is_exempt_match(old.event_type, old.title)
    and new.cancelled_reason = 'Exempt : pas de match' then
    -- Vrai adversaire publié à la place : redevient un match normal. Une
    -- annulation saisie à la main (autre motif) n'est jamais levée.
    new.cancelled_at := null;
    new.cancelled_reason := null;
  end if;
  return new;
end;
$$;

create trigger mark_exempt_match_trigger
before insert or update of title, event_type on public.events
for each row execute function public.mark_exempt_match();

-- Besoins automatiques d'un match : jamais pour un exempt. Appelée aussi quand
-- un exempt devient un vrai match, d'où la garde "pas déjà de besoins".
create or replace function public.auto_create_match_volunteer_needs()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_is_home boolean;
begin
  if public.is_exempt_match(new.event_type, new.title) then
    return new;
  end if;
  if exists (select 1 from public.event_volunteer_needs n where n.event_id = new.id) then
    return new;
  end if;

  v_is_home := coalesce(new.is_home, new.location = 'Domicile');

  if v_is_home then
    insert into public.event_volunteer_needs (event_id, role_code, required_count)
    values
      (new.id, 'GOUTER_ENCAS', 1),
      (new.id, 'BUVETTE', 1),
      (new.id, 'LAVAGE_MAILLOTS', 1);
  else
    insert into public.event_volunteer_needs (event_id, role_code, required_count)
    values (new.id, 'LAVAGE_MAILLOTS', 1);
  end if;

  return new;
end;
$function$;

create trigger exempt_becomes_match_needs_trigger
after update of title on public.events
for each row
when (
  public.is_exempt_match(old.event_type, old.title)
  and new.event_type = 'MATCH'
  and not public.is_exempt_match(new.event_type, new.title)
)
execute function public.auto_create_match_volunteer_needs();

-- Exempts déjà en base (6 au 07/12). cancelled_at ne déclenche aucune
-- notification (notify_event_change ne regarde que dates et lieux).
update public.events
set cancelled_at = now(), cancelled_reason = 'Exempt : pas de match'
where cancelled_at is null and public.is_exempt_match(event_type, title);
