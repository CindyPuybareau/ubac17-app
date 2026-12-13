import { describe, expect, it } from "vitest";
import { appleEmailVariants } from "./apple-email-aliases";
import { formatFirstName, formatLastName, formatPersonName, normalizeNameForMatching, sortByLastName } from "./names";
import { normalizePhone } from "./phone";

describe("noms", () => {
  it("prénoms composés et apostrophes bien écrits", () => {
    expect(formatFirstName("  jEAN-pierre ")).toBe("Jean-Pierre");
    expect(formatFirstName("marie claire")).toBe("Marie Claire");
    expect(formatFirstName("d'artagnan")).toBe("D'Artagnan");
  });

  it("nom en majuscules, et un repli quand tout est vide", () => {
    expect(formatLastName(" vidal ")).toBe("VIDAL");
    expect(formatPersonName("léo", "vidal")).toBe("Léo VIDAL");
    expect(formatPersonName(null, null)).toBe("Sans nom");
  });

  it("comparaison sans accents ni majuscules", () => {
    expect(normalizeNameForMatching("  Élodie ")).toBe(normalizeNameForMatching("elodie"));
  });

  it("tri alphabétique à la française", () => {
    const sorted = sortByLastName([{ n: "Écuyer" }, { n: "Durand" }, { n: "Fabre" }], (x) => x.n).map((x) => x.n);
    expect(sorted).toEqual(["Durand", "Écuyer", "Fabre"]);
  });
});

describe("téléphones", () => {
  it("le même numéro écrit de plusieurs façons donne la même valeur", () => {
    const variants = ["06 12 34 56 78", "06.12.34.56.78", "+33 6 12 34 56 78", "0033612345678"];
    expect(new Set(variants.map(normalizePhone)).size).toBe(1);
  });

  it("un numéro trop court ou vide est ignoré", () => {
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });
});

describe("adresses Apple (connexion)", () => {
  it("propose les deux autres domaines Apple, rien pour les autres adresses", () => {
    expect(appleEmailVariants("Leo@icloud.com")).toEqual(["leo@me.com", "leo@mac.com"]);
    expect(appleEmailVariants("leo@gmail.com")).toEqual([]);
  });
});
