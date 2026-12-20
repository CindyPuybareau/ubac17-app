"use client";

import { useEffect } from "react";
import Image from "next/image";

const RETRY_MS = 8000;

// Affiché quand la base ne répond pas : le lien est bon, la page revient
// toute seule (seulement si elle est à l'écran, jamais en arrière-plan).
export default function LinkRetry() {
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") window.location.reload();
    }, RETRY_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-16 text-center">
      <Image src="/logo.png" alt="UBAC" width={48} height={48} className="h-12 w-12 animate-pulse object-contain" />
      <p className="font-semibold text-zinc-900">Un instant, ça revient...</p>
      <p className="max-w-xs text-sm text-zinc-500">
        Ton lien est bon, c&apos;est l&apos;appli qui fait une petite pause. Cette page se recharge toute seule.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded-full bg-ubac-yellow px-4 py-2 text-sm font-semibold text-navy transition-colors hover:bg-ubac-yellow-dark"
      >
        Réessayer maintenant
      </button>
    </div>
  );
}
