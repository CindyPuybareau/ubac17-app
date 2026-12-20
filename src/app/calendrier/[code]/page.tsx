import type { Metadata } from "next";
import Image from "next/image";
import LinkRetry from "@/components/link-retry";
import { getSharedCalendar, isActiveShareCode } from "@/lib/shared-calendar-data";
import SharedCalendar from "./shared-calendar";

// Page ouverte sans compte : c'est le code du lien, créé et coupé par le
// Bureau (Vie du club > Calendrier partagé), qui donne l'accès. Elle ne reçoit
// que ce que laisse passer lib/shared-calendar.ts.
export const metadata: Metadata = {
  title: "Calendrier du club - UBAC",
  description: "Les matchs, entraînements et événements de l'UBAC.",
  robots: { index: false, follow: false },
  // Ajoutée à l'écran d'accueil, la page doit rouvrir ce calendrier et non la
  // page de connexion de l'appli (start_url du manifest général).
  manifest: null,
};

async function loadCalendar(code: string) {
  try {
    if (!(await isActiveShareCode(code))) return "inactive" as const;
    return await getSharedCalendar();
  } catch (error) {
    console.error(error);
    return "unavailable" as const;
  }
}

export default async function SharedCalendarPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const calendar = await loadCalendar(code);

  return (
    <div className="flex min-h-screen flex-1 flex-col bg-zinc-50">
      <header className="bg-gradient-to-br from-navy via-navy to-navy-dark px-4 py-4 shadow-md sm:px-6">
        <div className="mx-auto flex w-full max-w-5xl items-center gap-3">
          <Image src="/logo.png" alt="UBAC" width={44} height={44} className="h-11 w-11 object-contain" priority />
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-ubac-yellow">UBAC</p>
            <h1 className="text-lg font-bold text-white">Calendrier du club</h1>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-5 sm:px-6">
        {calendar === "unavailable" ? (
          <LinkRetry />
        ) : calendar !== "inactive" ? (
          <SharedCalendar events={calendar.events} teams={calendar.teams} />
        ) : (
          <p className="rounded-2xl border border-zinc-100 bg-white p-6 text-center text-sm text-zinc-600 shadow-sm">
            Ce lien n&apos;est plus actif. Demande le nouveau lien au Bureau de l&apos;UBAC.
          </p>
        )}
      </main>
    </div>
  );
}
