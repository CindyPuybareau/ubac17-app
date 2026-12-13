import { describe, expect, it } from "vitest";
import { computeAgeBand, computePlayerYearStatus } from "./season";
import { suggestTeamCategory } from "./team-assignment";

const saison2026 = new Date("2026-12-13T12:00:00Z");

describe("tranche d'âge selon la saison (2026-2027)", () => {
  it("place chaque année de naissance dans la bonne tranche", () => {
    expect(computeAgeBand("2021-03-01", saison2026)).toBe("U07");
    expect(computeAgeBand("2018-03-01", saison2026)).toBe("U9");
    expect(computeAgeBand("2014-03-01", saison2026)).toBe("U13");
    expect(computeAgeBand("2009-03-01", saison2026)).toBe("U18");
    expect(computeAgeBand("1990-03-01", saison2026)).toBe("SENIOR");
  });

  it("ne devine rien pour une date absurde ou absente", () => {
    expect(computeAgeBand("2025-01-01", saison2026)).toBeNull();
    expect(computeAgeBand(null, saison2026)).toBeNull();
  });
});

describe("1ère / 2ème année, rookie, surclassé", () => {
  it("U13 : 1ère puis 2ème année, sinon surclassé", () => {
    expect(computePlayerYearStatus("2015-06-01", "U13M", saison2026)).toEqual({ kind: "ANNEE", label: "1ère année" });
    expect(computePlayerYearStatus("2014-06-01", "U13M", saison2026)).toEqual({ kind: "ANNEE", label: "2ème année" });
    expect(computePlayerYearStatus("2016-06-01", "U13M", saison2026)).toEqual({ kind: "SPARRING" });
  });

  it("Séniors : rookie à 18 ans, ancien à 40 ans et plus", () => {
    expect(computePlayerYearStatus("2008-06-01", "Séniors M", saison2026)).toEqual({ kind: "ROOKIE" });
    expect(computePlayerYearStatus("1980-06-01", "Séniors M", saison2026)).toEqual({ kind: "OLD_SOLDIER" });
    expect(computePlayerYearStatus("1995-06-01", "Séniors M", saison2026)).toBeNull();
  });
});

describe("équipe proposée à l'inscription", () => {
  const joueur = { licenseType: "Joueur", referenceDate: saison2026 };

  it("selon l'âge et le sexe", () => {
    expect(suggestTeamCategory({ ...joueur, birthDate: "2014-03-01", sex: "Féminin" })).toBe("U13F");
    expect(suggestTeamCategory({ ...joueur, birthDate: "2014-03-01", sex: "Masculin" })).toBe("U13M");
    expect(suggestTeamCategory({ ...joueur, birthDate: "2018-03-01", sex: "Féminin" })).toBe("U9 Mixte");
  });

  it("loisirs à part, et rien pour un dirigeant", () => {
    expect(suggestTeamCategory({ licenseType: "Joueur Loisir", birthDate: "1985-01-01", sex: "Féminin" })).toBe("Loisirs F");
    expect(suggestTeamCategory({ licenseType: "Dirigeant", birthDate: "1985-01-01", sex: "Masculin" })).toBeNull();
  });

  it("aucune équipe inventée quand le club n'en a pas (U15 filles)", () => {
    expect(suggestTeamCategory({ ...joueur, birthDate: "2012-03-01", sex: "Féminin" })).toBeNull();
  });
});
