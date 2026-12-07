"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, Users } from "lucide-react";
import { formatFirstName, formatLastName, sortByLastName } from "@/lib/names";

// "Qui sera là ?" sur un événement tout le club, pour les familles et les
// coachs (retour de Cindy du 07/12). Le Bureau a déjà sa liste complète et
// l'export Excel. Présents et total seulement : ni absents, ni "en attente".
// Chargé à l'ouverture, et redemandé à chaque ouverture pour rester à jour.
type Participants = {
  present: { firstName: string | null; lastName: string | null }[];
  companions: number;
};

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

export default function ClubParticipants({ eventId }: { eventId: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Participants | null>(null);
  const [failed, setFailed] = useState(false);

  async function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/event-participants?eventId=${eventId}`);
      if (!res.ok) throw new Error(String(res.status));
      setData((await res.json()) as Participants);
    } catch {
      setFailed(true);
    }
  }

  const total = data ? data.present.length + data.companions : 0;

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 self-start rounded-full border border-navy/20 bg-white px-3 py-1.5 text-xs font-semibold text-navy transition-colors hover:bg-navy/5"
      >
        <Users className="h-3.5 w-3.5 shrink-0" />
        Qui sera là ?
        {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
      </button>

      {open && failed && (
        <p className="text-xs text-zinc-500">La liste n&apos;a pas pu être chargée. Réessaie dans un instant.</p>
      )}
      {open && !failed && !data && <div className="h-16 animate-pulse rounded-xl bg-zinc-100" />}
      {open && !failed && data && data.present.length === 0 && (
        <p className="text-xs text-zinc-500">Personne n&apos;a encore répondu présent.</p>
      )}
      {open && !failed && data && data.present.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl bg-navy/[0.04] p-3">
          <p className="text-xs text-zinc-700">
            <span className="font-semibold tabular-nums">{plural(data.present.length, "présent")}</span>
            {data.companions > 0 && (
              <>
                {" "}
                + <span className="font-semibold tabular-nums">{plural(data.companions, "accompagnant")}</span> ={" "}
                <span className="font-bold tabular-nums text-navy">{plural(total, "personne")}</span>
              </>
            )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {sortByLastName(data.present, (p) => p.lastName).map((p, i) => (
              <span
                key={i}
                className="inline-flex items-center gap-1 rounded-full bg-status-success/10 px-2.5 py-1 text-xs font-medium text-status-success"
              >
                {formatFirstName(p.firstName)}{" "}
                <span className="font-bold uppercase">{formatLastName(p.lastName)}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
