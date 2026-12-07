// Repère de chargement aux couleurs du club (logo qui pulse + barre jaune),
// même dessin que dashboard/loading.tsx. Partagé par le changement d'espace
// (dashboard-tabs.tsx) et le changement de mois (calendar-view.tsx).
// Retour de Cindy du 06/09 ("logo avec chargement bien placé, centré et tout !
// pas de retour à la ligne") : le texte ne se coupe jamais en deux lignes.
export default function ClubLoader({ label }: { label: string }) {
  return (
    <div role="status" className="flex flex-col items-center justify-center gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- même raison que
          club-reports-section.tsx : le logo doit s'afficher immédiatement, sans
          dépendre de l'optimisation à la volée de next/image. */}
      <img src="/logo.png" alt="" className="h-10 w-10 animate-pulse object-contain" />
      <div className="h-1.5 w-40 overflow-hidden rounded-full bg-zinc-200">
        <div className="h-full w-1/3 animate-[loading-bar_1.1s_ease-in-out_infinite] rounded-full bg-ubac-yellow" />
      </div>
      <p className="whitespace-nowrap text-sm font-medium text-zinc-500">{label}</p>
      <style>{`
        @keyframes loading-bar {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(300%); }
        }
      `}</style>
    </div>
  );
}
