-- Audit du 13/12 : la cloche de l'équipe était refusée (RLS de notifications,
-- réservée au coach de l'équipe et au Bureau) quand l'action venait de
-- quelqu'un d'autre : un coach qui se propose officiel sur le match d'une
-- autre équipe (2 refus le 13/12), un parent qui prend le maillot ou le goûter.
-- L'action elle-même passait, seul le message manquait.
--
-- Plutôt qu'ouvrir l'écriture de notifications à tous : une fonction qui
-- n'écrit le message que si la personne vient réellement d'agir sur CET
-- événement (inscription d'officiel faite par elle, ou tâche prise pour
-- elle-même / son enfant, dans les 10 dernières minutes), ou si elle est coach
-- de l'équipe ou au Bureau. L'équipe et les équipes ciblées viennent de
-- l'événement, jamais de l'appelant.
create or replace function public.notify_team_action(
  p_event_id uuid,
  p_title text,
  p_body text,
  p_category text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_team uuid;
  v_targets uuid[];
begin
  if v_uid is null then
    raise exception 'Non connecté.';
  end if;
  if p_category is not null and p_category <> 'ORGANISATION_NEED' then
    raise exception 'Catégorie inconnue.';
  end if;

  select e.team_id, e.target_team_ids into v_team, v_targets
  from public.events e
  where e.id = p_event_id;
  if not found then
    raise exception 'Événement introuvable.';
  end if;

  if not (
    public.is_club_admin()
    or (v_team is not null and public.is_team_coach(v_team))
    or exists (
      select 1 from public.match_official_roles r
      where r.event_id = p_event_id
        and r.created_by = v_uid
        and r.created_at > now() - interval '10 minutes'
    )
    or exists (
      select 1 from public.event_tasks t
      where t.event_id = p_event_id
        and t.created_at > now() - interval '10 minutes'
        and (
          exists (select 1 from public.players p where p.id = t.player_id and p.profile_id = v_uid)
          or exists (select 1 from public.parent_player pp where pp.player_id = t.player_id and pp.parent_id = v_uid)
        )
    )
  ) then
    raise exception 'Non autorisé.';
  end if;

  insert into public.notifications (team_id, target_team_ids, event_id, title, body, url, category)
  values (v_team, v_targets, p_event_id, left(p_title, 120), left(p_body, 400), '/dashboard', p_category);
end;
$$;

revoke execute on function public.notify_team_action(uuid, text, text, text) from public, anon;
grant execute on function public.notify_team_action(uuid, text, text, text) to authenticated;
