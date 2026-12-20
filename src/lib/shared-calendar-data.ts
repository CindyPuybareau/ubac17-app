import { unstable_cache } from "next/cache";
import { POSTGREST_MAX_ROWS } from "@/lib/batch";
import { getCachedTeams } from "@/lib/reference-cache";
import {
  SHARED_EVENT_COLUMNS,
  SHARED_EVENT_TYPES,
  toSharedEvents,
  type SharedEventRow,
} from "@/lib/shared-calendar";
import { isLinkCode } from "@/lib/link-code";
import { createServiceClient } from "@/lib/supabase/service";

// Jamais mis en cache : dès que le Bureau coupe le lien, il ne marche plus.
// Une erreur est levée, jamais confondue avec un lien coupé.
export async function isActiveShareCode(code: string): Promise<boolean> {
  if (!isLinkCode(code)) return false;
  const { data, error } = await createServiceClient()
    .from("club_settings")
    .select("id")
    .eq("shared_calendar_code", code)
    .maybeSingle();
  if (error) throw new Error(`[calendrier partagé] lecture du lien échouée: ${error.message}`);
  return Boolean(data);
}

// Même contenu pour tous les visiteurs, gardé une minute : un lien très
// partagé ne coûte pas une lecture de la base par visite. Une erreur est
// levée (donc jamais gardée en mémoire).
export const getSharedCalendar = unstable_cache(
  async () => {
    const supabase = createServiceClient();
    const now = new Date();
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString();
    const read = (types: string[]) =>
      supabase
        .from("events")
        .select(SHARED_EVENT_COLUMNS)
        .in("event_type", types)
        .gte("start_time", since)
        .order("start_time", { ascending: true })
        .limit(POSTGREST_MAX_ROWS);

    // Entraînements à part : les plus nombreux, pour que chaque lecture reste
    // loin de la limite des 1000 lignes.
    const [teamsRes, trainingsRes, othersRes] = await Promise.all([
      getCachedTeams(),
      read(["TRAINING"]),
      read(SHARED_EVENT_TYPES.filter((t) => t !== "TRAINING")),
    ]);
    const error = teamsRes.error ?? trainingsRes.error ?? othersRes.error;
    if (error) throw new Error(`[calendrier partagé] chargement échoué: ${error.message}`);

    const teams = (teamsRes.data ?? [])
      .filter((t) => !t.is_demo)
      .map((t) => ({ id: t.id as string, name: t.name as string | null, category: t.category as string | null }));
    const rows = [...(trainingsRes.data ?? []), ...(othersRes.data ?? [])] as SharedEventRow[];
    return { teams, events: toSharedEvents(rows, teams) };
  },
  ["shared-calendar"],
  { revalidate: 60, tags: ["shared-calendar"] }
);
