import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { sendEmail } from "@/lib/send-email";
import {
  COTISATION_RELANCE_COOLDOWN_DAYS,
  resolveContactEmail,
  sendCotisationRelances,
} from "@/lib/cotisation-relance";
import { volunteerRoleLabel } from "@/app/dashboard/event-volunteer-needs";
import { resolveBureauPushSubscriptions, resolveTeamPushSubscriptions, sendWebPush } from "@/lib/push-targets";
import { runBatched } from "@/lib/batch";

// Une pénalité encore due n'est jamais relancée plus souvent que ça — pas
// de date d'échéance propre à surveiller (contrairement à une licence),
// donc un cooldown plutôt qu'une fenêtre. Même délai que les cotisations
// (COTISATION_RELANCE_COOLDOWN_DAYS, voir lib/cotisation-relance.ts)
// depuis que "Relance pénalités" (retour de Cindy du 2026-08-22) a
// fusionné les deux mécanismes sous un seul interrupteur.

type PlayerRow = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  registration_email: string | null;
  profile_id: string | null;
  license_expires_at: string | null;
  license_expiry_alert_sent_at: string | null;
  medical_certificate_expires_at: string | null;
  medical_expiry_alert_sent_at: string | null;
};

type PenaliteRow = {
  id: string;
  player_id: string;
  amount: number;
  notes: string | null;
  penalite_date: string | null;
  last_auto_relance_sent_at: string | null;
  players: {
    first_name: string | null;
    last_name: string | null;
    registration_email: string | null;
    profile_id: string | null;
  } | null;
};

function formatDateFr(iso: string) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

async function runExpiryAlerts(supabase: ReturnType<typeof createServiceClient>) {
  // Interrupteur Bureau (onglet Accueil) — désactivé par défaut : aucune
  // alerte n'est envoyée tant que le Bureau ne l'a pas explicitement
  // activée depuis l'appli.
  const { data: settings } = await supabase
    .from("club_settings")
    .select("expiry_alert_enabled")
    .eq("id", true)
    .maybeSingle();
  if (!settings?.expiry_alert_enabled) {
    return { sent: 0, skippedNoEmail: 0, checked: 0, paused: true };
  }

  // Retour de Cindy du 2026-08-22 : n'est plus une relance en continu toute
  // l'année (fenêtre glissante 30 jours) mais une seule campagne annuelle,
  // en avril, avant que la saison suivante démarre — le cron continue de
  // tourner tous les jours (voir vercel.json), mais ne fait rien en dehors
  // d'avril.
  const now = new Date();
  if (now.getMonth() !== 3 /* avril, 0-indexé */) {
    return { sent: 0, skippedNoEmail: 0, checked: 0, paused: true, reason: "hors campagne (avril uniquement)" };
  }

  // Fenêtre bornée au démarrage de la saison suivante (1er août de l'année
  // en cours, même convention "saison = août -> juillet" que le reste de
  // l'appli, voir src/lib/ffbb.ts) — pas de borne basse : une échéance déjà
  // dépassée mérite tout autant un rappel.
  const windowEndIso = `${now.getFullYear()}-08-01`;

  const { data: playersData, error } = await supabase
    .from("players")
    .select(
      "id, first_name, last_name, registration_email, profile_id, license_expires_at, license_expiry_alert_sent_at, medical_certificate_expires_at, medical_expiry_alert_sent_at"
    )
    .is("archived_at", null)
    .or("license_expires_at.not.is.null,medical_certificate_expires_at.not.is.null");

  if (error) return { sent: 0, skippedNoEmail: 0, checked: 0, error: "Erreur lors de la lecture des données." };

  let sent = 0;
  let skippedNoEmail = 0;

  // Retour de l'audit du 05/10 ("il faut revoir les requêtes") : même
  // correctif que sendCotisationRelances (lib/cotisation-relance.ts) --
  // runBatched (limite 4) au lieu d'un membre après l'autre.
  await runBatched(
    ((playersData ?? []) as PlayerRow[]).map((p) => async () => {
      const dueLicense = Boolean(
        p.license_expires_at &&
          !p.license_expiry_alert_sent_at &&
          p.license_expires_at <= windowEndIso
      );
      const dueMedical = Boolean(
        p.medical_certificate_expires_at &&
          !p.medical_expiry_alert_sent_at &&
          p.medical_certificate_expires_at <= windowEndIso
      );
      if (!dueLicense && !dueMedical) return;

      const email = await resolveContactEmail(supabase, p);
      const fullName = [p.first_name, p.last_name].filter(Boolean).join(" ") || "ce membre";

      // Pas d'email trouvé : ni envoyé ni marqué "alerté" — si un email
      // est ajouté plus tard sur la fiche, le prochain passage du cron
      // enverra normalement le rappel au lieu de rester bloqué
      // indéfiniment.
      if (!email) {
        skippedNoEmail += 1;
        return;
      }

      const lines: string[] = [];
      if (dueLicense)
        lines.push(`- Licence FFBB : expire le ${formatDateFr(p.license_expires_at as string)}`);
      if (dueMedical)
        lines.push(
          `- Certificat médical : expire le ${formatDateFr(p.medical_certificate_expires_at as string)}`
        );

      const subject = `UBAC — Renouvellement à prévoir pour ${fullName}`;
      const body = `Bonjour,\n\nUn document arrive à échéance pour ${fullName} :\n${lines.join("\n")}\n\nMerci de vous rapprocher du Bureau pour le renouvellement.\n\nSportivement,\nL'UBAC`;

      const result = await sendEmail({ to: email, subject, body });
      // "simulated" (pas de fournisseur configuré, cas local) ne compte
      // jamais comme envoyé : sinon un prochain vrai passage en
      // production croirait l'alerte déjà partie alors qu'elle n'a
      // jamais existé.
      if (result.ok && !result.simulated) {
        sent += 1;
        const update: Record<string, string> = {};
        if (dueLicense) update.license_expiry_alert_sent_at = new Date().toISOString();
        if (dueMedical) update.medical_expiry_alert_sent_at = new Date().toISOString();
        const { error: markSentError } = await supabase.from("players").update(update).eq("id", p.id);
        // Audit du 31/08 : ce marqueur est ce qui empêche un renvoi — un
        // échec silencieux ici ferait relancer la même alerte les jours
        // suivants (toujours dans la fenêtre d'avril).
        if (markSentError) {
          console.error("[bureau-alerts] marquage alerte échéance échoué:", markSentError);
        }
      }
    }),
    4
  );

  return { sent, skippedNoEmail, checked: (playersData ?? []).length };
}

// Retour de Cindy du 07/09 : la logique d'envoi elle-même a déménagé dans
// lib/cotisation-relance.ts (partagée avec le bouton manuel "Relancer" de
// la carte KPI Bureau) -- cette fonction ne garde que ce qui est propre au
// cron : l'interrupteur Bureau, désactivé par défaut, qui protège contre
// tout envoi automatique tant qu'il n'a pas été explicitement activé
// (le bouton manuel, lui, l'ignore volontairement).
async function runCotisationRelances(supabase: ReturnType<typeof createServiceClient>) {
  const { data: settings } = await supabase
    .from("club_settings")
    .select("cotisation_relance_enabled")
    .eq("id", true)
    .maybeSingle();
  if (!settings?.cotisation_relance_enabled) {
    return { sent: 0, skippedNoEmail: 0, checked: 0, paused: true };
  }

  return sendCotisationRelances(supabase, { respectCooldown: true });
}

// Retour de Cindy du 2026-08-22 : "Relance pénalités" — même interrupteur
// que les cotisations (cotisation_relance_enabled), même cooldown, mais un
// message simple plutôt que le système de templates par saison/tarif de
// RELANCE_TEMPLATES (pensé pour les cotisations, sans rapport avec une
// pénalité ponctuelle).
async function runPenaliteRelances(supabase: ReturnType<typeof createServiceClient>) {
  const { data: settings } = await supabase
    .from("club_settings")
    .select("cotisation_relance_enabled")
    .eq("id", true)
    .maybeSingle();
  if (!settings?.cotisation_relance_enabled) {
    return { sent: 0, skippedNoEmail: 0, checked: 0, paused: true };
  }

  const cooldownStart = new Date();
  cooldownStart.setDate(cooldownStart.getDate() - COTISATION_RELANCE_COOLDOWN_DAYS);
  const cooldownStartIso = cooldownStart.toISOString();

  const { data: penalitesData, error } = await supabase
    .from("penalites")
    .select(
      "id, player_id, amount, notes, penalite_date, last_auto_relance_sent_at, players(first_name, last_name, registration_email, profile_id)"
    )
    .eq("statut", "EN_ATTENTE")
    .or(`last_auto_relance_sent_at.is.null,last_auto_relance_sent_at.lt.${cooldownStartIso}`);

  if (error) return { sent: 0, skippedNoEmail: 0, checked: 0, error: "Erreur lors de la lecture des données." };

  let sent = 0;
  let skippedNoEmail = 0;
  let checked = 0;

  // Retour de l'audit du 05/10 ("il faut revoir les requêtes") : même
  // correctif que sendCotisationRelances/runExpiryAlerts ci-dessus.
  await runBatched(
    ((penalitesData ?? []) as unknown as PenaliteRow[]).map((row) => async () => {
      const player = row.players;
      if (!player) return;
      checked += 1;

      const fullName = [player.first_name, player.last_name].filter(Boolean).join(" ") || "ce membre";
      const email = await resolveContactEmail(supabase, {
        id: row.player_id,
        registration_email: player.registration_email,
        profile_id: player.profile_id,
      });
      if (!email) {
        skippedNoEmail += 1;
        return;
      }

      const amountFr = row.amount.toLocaleString("fr-FR", { minimumFractionDigits: 2 });
      const dateLine = row.penalite_date ? ` (${formatDateFr(row.penalite_date)})` : "";
      const notesLine = row.notes ? `\nMotif : ${row.notes}` : "";
      const subject = `UBAC — Pénalité à régler pour ${fullName}`;
      const body = `Bonjour,\n\nUne pénalité de ${amountFr} €${dateLine} reste à régler pour ${fullName}.${notesLine}\n\nMerci de vous rapprocher du Bureau pour le règlement.\n\nSportivement,\nL'UBAC`;

      const result = await sendEmail({ to: email, subject, body });
      if (result.ok && !result.simulated) {
        sent += 1;
        const { error: markSentError } = await supabase
          .from("penalites")
          .update({ last_auto_relance_sent_at: new Date().toISOString() })
          .eq("id", row.id);
        if (markSentError) {
          console.error("[bureau-alerts] marquage relance pénalité échoué:", markSentError);
        }
      }
    }),
    4
  );

  return { sent, skippedNoEmail, checked };
}

// Un besoin relancé ce matin, pour le récapitulatif Bureau (voir
// runVolunteerNeedReminders).
type RemindedNeed = { roleLabel: string; remaining: number; eventId: string };

type VolunteerEventRow = {
  id: string;
  title: string | null;
  start_time: string;
  team_id: string | null;
  target_team_ids: string[] | null;
};

type VolunteerNeedRow = {
  id: string;
  event_id: string;
  role_code: string;
  custom_label: string | null;
  required_count: number;
};

// Relance des besoins bénévoles non pourvus, à J-7 PUIS à J-3 (retour de
// Cindy du 13/09, deux échéances distinctes ajoutées le 17/09 : "le but est
// que les gens se présentent", un seul rappel n'y suffisait pas toujours) :
// même interrupteur unique ("Besoins bénévoles") que notify_event_change
// côté SQL (voir 20261113010000_notify_event_change_trigger.sql) et
// notifyNewVolunteerNeed côté création — regroupée ici plutôt que dans une
// route cron séparée, pour la même raison que cotisations/pénalités
// juste au-dessus : le plan Vercel Hobby plafonne à 2 crons.
//
// Ciblage identique aux deux autres notifications de ce chantier : équipe
// (team_id/target_team_ids, y compris tous deux null = tout le club).
//
// Deux colonnes de marquage distinctes (reminder_sent_at pour J-7,
// reminder_sent_at_j3 pour J-3, migration 20260917000000) : une seule aurait
// empêché la relance à J-3 de se déclencher une fois celle à J-7 déjà
// envoyée pour ce même besoin.
type ReminderStage = { daysAhead: number; column: "reminder_sent_at" | "reminder_sent_at_j3" };

async function runVolunteerNeedRemindersForStage(
  supabase: ReturnType<typeof createServiceClient>,
  stage: ReminderStage
) {
  // J+N en heure de Paris — même construction que match-reminders (J+1).
  const parisNow = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Paris" }));
  const targetDay = new Date(
    parisNow.getFullYear(),
    parisNow.getMonth(),
    parisNow.getDate() + stage.daysAhead
  );
  const dayAfter = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate() + 1);

  const { data: eventsData, error: eventsError } = await supabase
    .from("events")
    .select("id, title, start_time, team_id, target_team_ids")
    // Annulé ou exempt (07/12, voir la migration exempt_matches) : aucun
    // bénévole à chercher -- match-reminders filtrait déjà, pas ce rappel-ci.
    .is("cancelled_at", null)
    .gte("start_time", targetDay.toISOString())
    .lt("start_time", dayAfter.toISOString());

  if (eventsError || !eventsData || eventsData.length === 0) {
    return { sent: 0, checked: 0, reminded: [] as RemindedNeed[] };
  }

  const events = eventsData as VolunteerEventRow[];
  const eventIds = events.map((e) => e.id);

  const { data: needsData, error: needsError } = await supabase
    .from("event_volunteer_needs")
    .select("id, event_id, role_code, custom_label, required_count")
    .in("event_id", eventIds)
    .is(stage.column, null);

  if (needsError || !needsData || needsData.length === 0) {
    return { sent: 0, checked: 0, reminded: [] as RemindedNeed[] };
  }

  const needs = needsData as VolunteerNeedRow[];
  const needIds = needs.map((n) => n.id);

  const { data: signupsData } = await supabase
    .from("event_volunteer_signups")
    .select("need_id")
    .in("need_id", needIds);

  const signupCountByNeedId = new Map<string, number>();
  (signupsData ?? []).forEach((s) => {
    const needId = s.need_id as string;
    signupCountByNeedId.set(needId, (signupCountByNeedId.get(needId) ?? 0) + 1);
  });

  const eventById = new Map(events.map((e) => [e.id, e]));

  // Retour de l'audit du 08/10 ("il faut revoir les requêtes", suite) :
  // plusieurs besoins non pourvus (goûter, buvette, table de marque...)
  // partagent souvent le même événement, donc la même équipe/portée --
  // resolveTeamPushSubscriptions (jusqu'à 5 requêtes, lib/push-targets.ts)
  // était relancée à l'identique pour chacun. Mémorisée ici par clé
  // équipe/portée, le temps d'un seul passage de cette fonction : la
  // PROMESSE est mise en cache (pas seulement le résultat), pour que deux
  // besoins traités en parallèle par runBatched partagent le même appel
  // en vol au lieu d'en déclencher chacun un.
  const pushTargetsCache = new Map<string, ReturnType<typeof resolveTeamPushSubscriptions>>();
  function getPushTargetsCached(teamId: string | null, targetTeamIds: string[] | null) {
    const key = teamId ?? (targetTeamIds ?? []).join(",");
    let cached = pushTargetsCache.get(key);
    if (!cached) {
      cached = resolveTeamPushSubscriptions(supabase, { teamId, targetTeamIds });
      pushTargetsCache.set(key, cached);
    }
    return cached;
  }

  let sent = 0;
  const reminded: RemindedNeed[] = [];
  // Retour de l'audit du 05/10 ("il faut revoir les requêtes") : même
  // correctif que les deux fonctions précédentes.
  await runBatched(
    needs.map((need) => async () => {
    const filled = signupCountByNeedId.get(need.id) ?? 0;
      if (filled >= need.required_count) return; // déjà complet, rien à relancer

      const event = eventById.get(need.event_id);
      if (!event) return;

      const roleLabel = volunteerRoleLabel(need.role_code, need.custom_label);
      const remaining = need.required_count - filled;
      const dateLabel = new Date(event.start_time).toLocaleDateString("fr-FR", {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: "Europe/Paris",
      });
      reminded.push({ roleLabel, remaining, eventId: event.id });
      const title = "Besoin bénévole non pourvu";
      const body = `${roleLabel} — encore ${remaining} place${remaining > 1 ? "s" : ""} pour ${
        event.title ?? "un événement"
      } du ${dateLabel}.`;

      const { error: teamNotifError } = await supabase.from("notifications").insert({
        team_id: event.team_id,
        target_team_ids: event.target_team_ids,
        event_id: event.id,
        title,
        body,
        url: "/dashboard",
      });
      if (teamNotifError) {
        console.error("[bureau-alerts] notification relance besoin (équipe) échouée:", teamNotifError);
      }

      // Retour de Cindy du 17/09 ("je veux des push réels pour...").
      try {
        const targets = await getPushTargetsCached(event.team_id, event.target_team_ids);
        await sendWebPush(targets, { title, body, url: "/dashboard" });
      } catch (pushError) {
        console.error("[bureau-alerts] push relance besoin échoué:", pushError);
      }

      // Marqué "relancé" même si l'un des deux inserts ci-dessus a
      // échoué : même logique que match-reminders (reminder_sent_at) —
      // ce n'est pas une erreur à réessayer demain, sans quoi ce même
      // besoin serait relancé indéfiniment tant qu'il resterait non
      // pourvu.
      const { error: markSentError } = await supabase
        .from("event_volunteer_needs")
        .update({ [stage.column]: new Date().toISOString() })
        .eq("id", need.id);
      if (markSentError) {
        console.error(`[bureau-alerts] marquage ${stage.column} (besoin) échoué:`, markSentError);
      } else {
        sent += 1;
      }
    }),
    4
  );

  return { sent, checked: needs.length, reminded };
}

async function runVolunteerNeedReminders(supabase: ReturnType<typeof createServiceClient>) {
  const { data: settings } = await supabase
    .from("club_settings")
    .select("volunteer_need_alerts_enabled")
    .eq("id", true)
    .maybeSingle();
  if (!settings?.volunteer_need_alerts_enabled) {
    return { sent: 0, checked: 0, paused: true };
  }

  const [j7, j3] = await Promise.all([
    runVolunteerNeedRemindersForStage(supabase, { daysAhead: 7, column: "reminder_sent_at" }),
    runVolunteerNeedRemindersForStage(supabase, { daysAhead: 3, column: "reminder_sent_at_j3" }),
  ]);

  // Récapitulatif Bureau (audit visuel du 12/11, validé par Cindy) : UNE
  // notification par jour au lieu d'une par besoin -- les relances besoin
  // par besoin ci-dessus restent adressées aux familles des équipes
  // concernées, mais n'arrivent plus dans la cloche du Bureau (voir la
  // migration 20261112110000_bureau_notifications_only_actionable.sql).
  const reminded = [...j7.reminded, ...j3.reminded];
  if (reminded.length > 0) {
    const places = reminded.reduce((sum, r) => sum + r.remaining, 0);
    const eventCount = new Set(reminded.map((r) => r.eventId)).size;
    const byRole = new Map<string, number>();
    reminded.forEach((r) => byRole.set(r.roleLabel, (byRole.get(r.roleLabel) ?? 0) + r.remaining));
    const detail = Array.from(byRole.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([label, n]) => (n > 1 ? `${label} ×${n}` : label))
      .join(", ");
    const title = "Besoins bénévoles à pourvoir";
    const body = `${places} place${places > 1 ? "s" : ""} à trouver sur ${eventCount} événement${
      eventCount > 1 ? "s" : ""
    } (dans 3 et 7 jours) : ${detail}.`;
    const { error: digestError } = await supabase
      .from("notifications")
      .insert({ restricted_audience: "BUREAU", title, body, url: "/dashboard" });
    if (digestError) {
      console.error("[bureau-alerts] récapitulatif Bureau échoué:", digestError);
    }
    try {
      await sendWebPush(await resolveBureauPushSubscriptions(supabase), { title, body, url: "/dashboard" });
    } catch (pushError) {
      console.error("[bureau-alerts] push récapitulatif Bureau échoué:", pushError);
    }
  }

  return { sent: j7.sent + j3.sent, checked: j7.checked + j3.checked };
}

// Rappels Bureau automatiques, tous regroupés dans une seule tâche
// planifiée (le plan Vercel Hobby plafonne à 2 crons — /api/cron/match-
// reminders occupe déjà le premier) : échéances (licence FFBB, certificat
// médical) + relance des cotisations/pénalités encore impayées + relance
// J-7 puis J-3 des besoins bénévoles non pourvus (retour de Cindy du 13/09).
// Déclenché une fois par jour (voir vercel.json), protégé par CRON_SECRET.
// Fermé par défaut (fail closed) : sans la variable posée côté Vercel, la
// route refuse tout appel plutôt que de rester ouverte à qui la devine.
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET non configuré." }, { status: 500 });
  }
  const auth = request.headers.get("authorization");
  if (auth !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Non autorisé." }, { status: 401 });
  }

  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  const [expiry, cotisations, penalites, volunteerNeeds] = await Promise.all([
    runExpiryAlerts(supabase),
    runCotisationRelances(supabase),
    runPenaliteRelances(supabase),
    runVolunteerNeedReminders(supabase),
  ]);

  return NextResponse.json({ expiry, cotisations, penalites, volunteerNeeds });
}
