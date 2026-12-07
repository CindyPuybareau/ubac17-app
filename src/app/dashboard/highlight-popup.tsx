"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Megaphone, X } from "lucide-react";
import { highlightEventDay, pickHighlightToOpen, type FeaturedHighlight } from "@/lib/featured-highlights";
import { markHighlightSeen, readSeenHighlightIds } from "@/lib/seen-highlights";
import { useSectionNav } from "./section-nav-context";

// Demande du club (07/12) : les affiches visibles dès l'arrivée, alors que
// l'appli s'ouvre sur le Calendrier et qu'elles vivent dans le Tableau de bord.
// Une fenêtre avec l'affiche en grand, et des règles pour ne jamais lasser :
// - une affiche vue ("C'est noté !", croix, appui à côté) ne s'ouvre plus jamais sur
//   cet appareil (seen-highlights.ts) ;
// - une seule par ouverture de l'appli, la suivante attend la prochaine fois ;
// - jamais avec la demande de présence (pending-rsvp-popup.tsx), qui passe
//   toujours avant ;
// - seulement les affiches récentes ou liées à un événement à venir
//   (pickHighlightToOpen).

// Hors du composant : changer d'espace ou revenir sur la page ne compte pas
// comme une nouvelle ouverture de l'appli.
let decidedForThisOpening = false;
// Le temps que la page soit affichée et que la demande de présence se montre.
const OPEN_DELAY_MS = 900;

export default function HighlightPopup({
  highlights,
  calendarSectionKey,
}: {
  highlights: FeaturedHighlight[];
  // Clé de la section Calendrier de l'espace affiché ; null = pas de bouton
  // "Voir l'événement" (Espace Enfant, qui ne sait pas ouvrir un jour précis).
  calendarSectionKey: string | null;
}) {
  const router = useRouter();
  const { requestSection } = useSectionNav();
  const [current, setCurrent] = useState<FeaturedHighlight | null>(null);

  useEffect(() => {
    if (decidedForThisOpening) return;
    const timer = setTimeout(() => {
      if (decidedForThisOpening) return;
      decidedForThisOpening = true;
      // Arrivée par un lien vers un jour ou une fiche précise : on laisse la
      // personne à ce qu'elle est venue voir.
      const params = new URLSearchParams(window.location.search);
      if (params.has("day") || params.has("openMember")) return;
      if (document.querySelector("[data-rsvp-popup]")) return;
      const seen = readSeenHighlightIds();
      if (!seen) return;
      const highlight = pickHighlightToOpen(highlights, seen, new Date());
      if (!highlight) return;
      if (!highlight.imageUrl) {
        setCurrent(highlight);
        return;
      }
      // Image chargée avant d'ouvrir : jamais une fenêtre vide.
      const image = new Image();
      image.onload = () => setCurrent(highlight);
      image.src = highlight.imageUrl;
    }, OPEN_DELAY_MS);
    return () => clearTimeout(timer);
    // Décidé une seule fois, à l'arrivée : une affiche ajoutée pendant que
    // l'appli est ouverte attend la prochaine ouverture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function close() {
    if (current) markHighlightSeen(current.id);
    setCurrent(null);
  }

  useEffect(() => {
    if (!current) return;
    const id = current.id;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      markHighlightSeen(id);
      setCurrent(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [current]);

  if (!current) return null;

  const eventDay = !current.linkUrl && calendarSectionKey ? highlightEventDay(current) : null;
  const hasAction = Boolean(current.linkUrl || eventDay);

  function openEvent(sectionKey: string, day: string) {
    close();
    // Paramètres actuels gardés (?tab=...) : on reste dans le même espace.
    const params = new URLSearchParams(window.location.search);
    params.set("month", day.slice(0, 7));
    params.set("day", day);
    requestSection(sectionKey);
    router.push(`/dashboard?${params.toString()}`, { scroll: false });
  }

  const actionClass =
    "flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-ubac-yellow px-4 py-2.5 text-sm font-semibold text-navy transition-colors hover:bg-ubac-yellow-dark";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={close}
    >
      <div
        // Clavier et lecteurs d'écran arrivent dans la fenêtre, sans liseré
        // autour d'un bouton que personne n'a choisi.
        ref={(node) => node?.focus()}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`À la une : ${current.title}`}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90dvh] w-full max-w-sm flex-col gap-3 rounded-2xl bg-white p-4 shadow-xl outline-none"
      >
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-1.5 text-sm font-bold text-navy">
            <Megaphone className="h-4 w-4 shrink-0 text-ubac-yellow-dark" />À la une
          </p>
          <button
            type="button"
            onClick={close}
            aria-label="Fermer"
            className="-mr-1 shrink-0 rounded-full p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {current.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={current.imageUrl}
            alt={current.title}
            className="min-h-0 w-full flex-1 rounded-xl object-contain"
          />
        ) : (
          <p className="rounded-xl bg-navy px-4 py-12 text-center text-lg font-bold text-white">
            {current.title}
          </p>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={close}
            className={
              hasAction
                ? "flex-1 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-4 py-2.5 text-sm font-semibold text-zinc-700 transition-colors hover:bg-zinc-50"
                : "flex-1 rounded-full bg-navy px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-navy-dark"
            }
          >
            C&apos;est noté !
          </button>
          {current.linkUrl && (
            <a href={current.linkUrl} target="_blank" rel="noreferrer" onClick={close} className={actionClass}>
              En savoir plus
              <ArrowRight className="h-4 w-4 shrink-0" />
            </a>
          )}
          {eventDay && calendarSectionKey && (
            <button
              type="button"
              onClick={() => openEvent(calendarSectionKey, eventDay)}
              className={actionClass}
            >
              Voir l&apos;événement
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
