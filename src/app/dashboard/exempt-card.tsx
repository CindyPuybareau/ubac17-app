import type { ReactNode } from "react";
import { CalendarDays } from "lucide-react";

// Carte d'un match "Exempt" (retour de Cindy du 07/12 : "exempt veut dire
// que l'on ne joue pas... il ne se passe rien finalement") : l'équipe, la
// date et "pas de match", aussi sobre qu'une carte d'entraînement. Ni
// présences, ni score, ni e-Marque, ni lieu/itinéraire, ni Organisation.
// Composant volontairement à part : la carte des VRAIS matchs n'est pas
// touchée, elle est seulement court-circuitée par isExemptMatch
// (lib/match-display.ts). L'heure publiée par la FFBB n'est pas affichée,
// elle ne correspond à rien. Partagée par tous les espaces.
export default function ExemptCard({
  teamName,
  startTime,
  actions,
  className = "",
}: {
  teamName: string | null;
  startTime: string;
  // Modifier / Supprimer, seulement pour qui gère l'événement.
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex items-start justify-between gap-2 rounded-2xl border border-l-4 border-zinc-100 border-l-zinc-300 bg-white p-4 shadow-sm ${className}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        {teamName && (
          <span className="text-xs font-semibold uppercase tracking-wide text-ubac-blue">{teamName}</span>
        )}
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-bold uppercase text-zinc-600">
          Exempt
        </span>
        <span className="text-sm font-medium text-zinc-600">Pas de match</span>
        <span className="flex items-center gap-1 text-sm text-zinc-500">
          <CalendarDays className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          {new Date(startTime).toLocaleDateString("fr-FR", {
            timeZone: "Europe/Paris",
            weekday: "short",
            day: "numeric",
            month: "short",
          })}
        </span>
      </div>
      {actions}
    </div>
  );
}
