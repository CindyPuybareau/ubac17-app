import { describe, expect, it } from "vitest";
import { computeTrainingsWindow } from "./trainings-window";

// La grille d'un mois, cases grises comprises, doit tenir dans la période
// chargée -- sinon le calendrier montre un mois incomplet (07/12).
function gridFits(year: number, month: number, window: { start: string; end: string }) {
  const first = new Date(year, month, 1);
  const gridStart = new Date(year, month, 1 - ((first.getDay() + 6) % 7));
  const last = new Date(year, month + 1, 0);
  const gridEnd = new Date(year, month + 1, 0 + (6 - ((last.getDay() + 6) % 7)), 23, 59, 59);
  return gridStart >= new Date(window.start) && gridEnd <= new Date(window.end);
}

const now = new Date(2026, 11, 7, 12);

describe("computeTrainingsWindow", () => {
  it("mois en cours : le mois et ses deux voisins, sans rien demander de plus", () => {
    const w = computeTrainingsWindow(null, now, false);
    for (const m of [10, 11, 12]) expect(gridFits(2026, m, w)).toBe(true);
    expect(gridFits(2027, 1, w)).toBe(false);
  });

  it("famille ou coach qui parcourt : 3 mois de chaque côté", () => {
    const w = computeTrainingsWindow("2027-03", now, false);
    for (const m of [0, 1, 2, 3, 4, 5]) expect(gridFits(2027, m, w)).toBe(true);
  });

  it("Bureau : 1 mois de chaque côté seulement (charge de la base, 07/12)", () => {
    const w = computeTrainingsWindow("2027-03", now, true);
    for (const m of [1, 2, 3]) expect(gridFits(2027, m, w)).toBe(true);
    expect(gridFits(2027, 5, w)).toBe(false);
  });

  it("le mois voulu et ses voisins sont toujours couverts, toute l'année", () => {
    for (let i = 0; i < 24; i++) {
      const target = new Date(2026, i, 1);
      const param = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}`;
      for (const wholeClub of [true, false]) {
        const w = computeTrainingsWindow(param, now, wholeClub);
        for (const d of [-1, 0, 1]) {
          const m = new Date(2026, i + d, 1);
          expect(gridFits(m.getFullYear(), m.getMonth(), w)).toBe(true);
        }
      }
    }
  });

  it("ignore un mois mal écrit dans l'adresse", () => {
    expect(computeTrainingsWindow("2027-13", now, false)).toEqual(computeTrainingsWindow(null, now, false));
    expect(computeTrainingsWindow("n'importe quoi", now, false)).toEqual(computeTrainingsWindow(null, now, false));
  });
});
