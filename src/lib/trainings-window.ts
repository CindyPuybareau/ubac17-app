// Période d'entraînements chargée par le tableau de bord (page.tsx) autour du
// mois affiché (?month=AAAA-MM).
//
// Point du 07/12 (base arrêtée les 04/12 et 06/12 pendant que quelqu'un
// faisait défiler les mois) : chaque flèche du calendrier rechargeait toute la
// page. La période est maintenant assez large pour que la plupart des
// changements de mois ne demandent plus rien à la base :
// - mois en cours (l'ouverture normale) : 1 mois de chaque côté ;
// - autre mois (la personne est en train de parcourir le calendrier) : 3 mois
//   de chaque côté, SAUF pour un membre du Bureau, qui reste à 1 mois. Lui
//   charge les entraînements de tout le club : 7 mois d'un coup doublaient le
//   temps de chargement, et la base s'est arrêtée pendant l'essai du 07/12.
// Les 7 jours de marge couvrent les cases grises de la grille (6 au plus) et
// l'écart d'heure entre le serveur (UTC) et Paris.
const MARGIN_DAYS = 7;

export type TrainingsWindow = { start: string; end: string };

export function computeTrainingsWindow(
  requestedMonth: string | null,
  now: Date,
  wholeClub: boolean
): TrainingsWindow {
  const isValid = requestedMonth !== null && /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth);
  const year = isValid ? Number(requestedMonth.slice(0, 4)) : now.getFullYear();
  const month = isValid ? Number(requestedMonth.slice(5, 7)) - 1 : now.getMonth();
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth();
  const radius = isCurrentMonth || wholeClub ? 1 : 3;
  return {
    start: new Date(year, month - radius, 1 - MARGIN_DAYS).toISOString(),
    end: new Date(year, month + radius + 1, MARGIN_DAYS, 23, 59, 59).toISOString(),
  };
}
