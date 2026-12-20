"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import ClubLoader from "@/app/dashboard/club-loader";
import ItineraryButton from "@/app/dashboard/itinerary-button";
import { venueQuery } from "@/app/dashboard/salles";
import ChildCalendarTab from "@/app/enfant/view/child-calendar-tab";
import type { ChildEvent } from "@/app/enfant/view/child-dashboard";
import { filterSharedEvents, type SharedEventKind, type SharedTeam } from "@/lib/shared-calendar";
import { groupTeamsByPrimarySecondary, teamLabel } from "@/lib/teams";

const KINDS: { value: SharedEventKind; label: string }[] = [
  { value: "all", label: "Tout" },
  { value: "matches", label: "Matchs et tournois" },
  { value: "trainings", label: "Entraînements" },
  { value: "club", label: "Événements" },
];

const subscribe = () => () => {};

// Le calendrier en lecture seule de l'espace Enfant, avec deux filtres.
export default function SharedCalendar({ events, teams }: { events: ChildEvent[]; teams: SharedTeam[] }) {
  // Les heures dépendent du fuseau du visiteur : rendu seulement dans son
  // navigateur, jamais sur le serveur (à l'heure UTC).
  const isBrowser = useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  );
  const [kind, setKind] = useState<SharedEventKind>("all");
  const [teamId, setTeamId] = useState("");

  const groups = useMemo(() => groupTeamsByPrimarySecondary(teams), [teams]);
  const filtered = useMemo(() => {
    const group = groups.find((g) => g.primary.id === teamId);
    const teamIds = group ? [group.primary.id, ...group.secondaries.map((s) => s.id)] : null;
    return filterSharedEvents(events, { kind, teamIds });
  }, [events, groups, kind, teamId]);

  if (!isBrowser) {
    return (
      <div className="py-16">
        <ClubLoader label="Chargement du calendrier..." />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <button
              key={k.value}
              type="button"
              aria-pressed={kind === k.value}
              onClick={() => setKind(k.value)}
              className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                kind === k.value
                  ? "border-navy bg-navy text-white"
                  : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
        <select
          aria-label="Choisir une équipe"
          value={teamId}
          onChange={(e) => setTeamId(e.target.value)}
          className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 focus:border-ubac-blue focus:outline-none focus:ring-1 focus:ring-ubac-blue sm:w-52"
        >
          <option value="">Toutes les équipes</option>
          {groups.map(({ primary }) => (
            <option key={primary.id} value={primary.id}>
              {teamLabel(primary)}
            </option>
          ))}
        </select>
      </div>
      <ChildCalendarTab
        events={filtered}
        renderEventExtra={(e) => {
          const place = e.cancelledAt ? null : venueQuery(e);
          return place ? (
            <div className="mt-2">
              <ItineraryButton query={place} />
            </div>
          ) : null;
        }}
      />
    </div>
  );
}
