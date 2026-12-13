-- Audit du 13/12 : le lien d'agenda (calendar_token) et le code de l'espace
-- Enfant (family_access_code) vivaient sur `profiles`, que tout compte connecté
-- peut lire en entier pour les lignes qu'il voit (test du 13/12 : un coach
-- voyait 4 liens d'agenda et 8 codes Enfant d'autres familles). La migration
-- 20261028010000 n'avait jamais été appliquée, et son "revoke select
-- (colonne)" aurait été sans effet (droit de lecture sur toute la table).
--
-- Ils déménagent dans profile_secrets, que personne ne lit directement : seules
-- les fonctions ci-dessous (security definer) y accèdent, chacune comme avant.
-- L'appli n'appelle que ces fonctions : aucun changement de son côté.
-- Les codes ne changent pas ; l'ancienne case de `profiles` est vidée, pas
-- supprimée.

create table if not exists public.profile_secrets (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  calendar_token uuid unique,
  family_access_code uuid unique
);
alter table public.profile_secrets enable row level security;
revoke all on public.profile_secrets from anon, authenticated;

insert into public.profile_secrets (profile_id, calendar_token, family_access_code)
select id, calendar_token, family_access_code
from public.profiles
where calendar_token is not null or family_access_code is not null
on conflict (profile_id) do nothing;

create or replace function public.my_calendar_token()
returns uuid language sql security definer stable set search_path = public
as $$
  select calendar_token from public.profile_secrets where profile_id = auth.uid();
$$;

create or replace function public.my_family_access_code()
returns uuid language sql security definer stable set search_path = public
as $$
  select family_access_code from public.profile_secrets where profile_id = auth.uid();
$$;

create or replace function public.regenerate_calendar_token()
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_token uuid := gen_random_uuid();
begin
  if auth.uid() is null then
    raise exception 'Non connecté.';
  end if;
  insert into public.profile_secrets (profile_id, calendar_token)
  values (auth.uid(), v_token)
  on conflict (profile_id) do update set calendar_token = excluded.calendar_token;
  return v_token;
end;
$$;

create or replace function public.regenerate_family_access_code()
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_code uuid := gen_random_uuid();
begin
  if auth.uid() is null then
    raise exception 'Non connecté.';
  end if;
  insert into public.profile_secrets (profile_id, family_access_code)
  values (auth.uid(), v_code)
  on conflict (profile_id) do update set family_access_code = excluded.family_access_code;
  return v_code;
end;
$$;

-- Idempotente (retour de Cindy du 11/09) : renvoie le code existant, n'en crée
-- un que la toute première fois.
create or replace function public.get_or_create_family_access_code()
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_code uuid;
begin
  if auth.uid() is null then
    raise exception 'Non connecté.';
  end if;
  insert into public.profile_secrets (profile_id, family_access_code)
  values (auth.uid(), gen_random_uuid())
  on conflict (profile_id) do update
    set family_access_code = coalesce(public.profile_secrets.family_access_code, excluded.family_access_code)
  returning family_access_code into v_code;
  return v_code;
end;
$$;

create or replace function public.family_access_children(p_code uuid)
returns table(id uuid, first_name text)
language plpgsql stable security definer set search_path = public
as $$
declare
  v_parent_id uuid;
begin
  select s.profile_id into v_parent_id from public.profile_secrets s where s.family_access_code = p_code;
  if v_parent_id is null then
    return;
  end if;

  return query
  select p.id, p.first_name
  from public.players p
  join public.parent_player pp on pp.player_id = p.id
  where pp.parent_id = v_parent_id
    and p.pin_hash is not null
    and p.profile_id is distinct from v_parent_id;
end;
$$;

create or replace function public.verify_child_pin(p_code uuid, p_player_id uuid, p_pin text)
returns uuid
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_parent_id uuid;
  v_hash text;
  v_attempts integer;
  v_locked_until timestamptz;
  v_new_attempts integer;
begin
  select s.profile_id into v_parent_id from public.profile_secrets s where s.family_access_code = p_code;
  if v_parent_id is null then
    return null;
  end if;

  select p.pin_hash, p.pin_failed_attempts, p.pin_locked_until
    into v_hash, v_attempts, v_locked_until
  from public.players p
  join public.parent_player pp on pp.player_id = p.id
  where p.id = p_player_id and pp.parent_id = v_parent_id
  for update of p;

  if v_hash is null then
    return null;
  end if;

  if v_locked_until is not null and v_locked_until > now() then
    raise exception 'Trop de tentatives, réessaie dans quelques minutes.';
  end if;

  if crypt(p_pin, v_hash) = v_hash then
    update public.players
    set pin_failed_attempts = 0, pin_locked_until = null, last_child_login_at = now()
    where id = p_player_id;
    return p_player_id;
  end if;

  v_new_attempts := coalesce(v_attempts, 0) + 1;
  if v_new_attempts >= 5 then
    update public.players
    set pin_failed_attempts = 0, pin_locked_until = now() + interval '15 minutes'
    where id = p_player_id;
  else
    update public.players
    set pin_failed_attempts = v_new_attempts
    where id = p_player_id;
  end if;
  return null;
end;
$$;

create or replace function public.calendar_feed_events(p_token uuid)
returns table(id uuid, title text, event_type text, is_home boolean, location text, salle text, away_venue_address text, start_time timestamptz, end_time timestamptz, team_name text)
language plpgsql stable security definer set search_path = public
as $$
declare
  v_profile_id uuid;
begin
  select s.profile_id into v_profile_id from public.profile_secrets s where s.calendar_token = p_token;
  if v_profile_id is null then
    return;
  end if;

  return query
  select
    e.id, e.title, e.event_type, e.is_home, e.location, e.salle,
    e.away_venue_address,
    e.start_time, e.end_time,
    coalesce(t.name, 'Tous les groupes') as team_name
  from public.events e
  left join public.teams t on t.id = e.team_id
  where (e.team_id is null and e.target_team_ids is null)
     or e.team_id in (
       select tp.team_id
       from public.parent_player pp
       join public.team_players tp on tp.player_id = pp.player_id
       where pp.parent_id = v_profile_id
       union
       select tp2.team_id
       from public.players pl
       join public.team_players tp2 on tp2.player_id = pl.id
       where pl.profile_id = v_profile_id
       union
       select tc.team_id
       from public.team_coaches tc
       where tc.coach_id = v_profile_id
     )
     or (
       e.target_team_ids is not null
       and e.target_team_ids && (
         select coalesce(array_agg(team_id), '{}') from (
           select tp.team_id
           from public.parent_player pp
           join public.team_players tp on tp.player_id = pp.player_id
           where pp.parent_id = v_profile_id
           union
           select tp2.team_id
           from public.players pl
           join public.team_players tp2 on tp2.player_id = pl.id
           where pl.profile_id = v_profile_id
           union
           select tc.team_id
           from public.team_coaches tc
           where tc.coach_id = v_profile_id
         ) as my_teams
       )
     )
  order by e.start_time;
end;
$$;

-- Les codes sont désormais dans profile_secrets : l'ancienne case, lisible par
-- d'autres comptes, est vidée (colonnes gardées, rien de supprimé).
update public.profiles
set calendar_token = null, family_access_code = null
where calendar_token is not null or family_access_code is not null;
