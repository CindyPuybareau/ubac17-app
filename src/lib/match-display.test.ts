import { describe, expect, it } from "vitest";
import { isExemptMatch, parseMatchTitle } from "./match-display";

describe("isExemptMatch (matchs « Exempt », 07/12)", () => {
  it("reconnaît les titres FFBB d'un exempt", () => {
    expect(isExemptMatch("MATCH", "vs Exempt")).toBe(true);
    expect(isExemptMatch("MATCH", "@ EXEMPT")).toBe(true);
    expect(isExemptMatch("MATCH", "Exempte")).toBe(true);
    expect(isExemptMatch("MATCH", "  vs   exempt  ")).toBe(true);
  });

  it("ne prend jamais un vrai adversaire pour un exempt", () => {
    expect(isExemptMatch("MATCH", "vs Exempt Basket Club")).toBe(false);
    expect(isExemptMatch("MATCH", "@ LA ROCHELLE")).toBe(false);
    expect(isExemptMatch("MATCH", null)).toBe(false);
  });

  it("ne concerne que les matchs officiels", () => {
    expect(isExemptMatch("FRIENDLY", "vs Exempt")).toBe(false);
    expect(isExemptMatch("TRAINING", "Exempt")).toBe(false);
  });
});

describe("parseMatchTitle", () => {
  it("lit domicile / extérieur depuis le préfixe FFBB", () => {
    expect(parseMatchTitle("vs SAINT ROGATIEN")).toEqual({ opponent: "SAINT ROGATIEN", isHome: true });
    expect(parseMatchTitle("@ CIVRAY USC")).toEqual({ opponent: "CIVRAY USC", isHome: false });
  });

  it("laisse inconnu un titre saisi à la main", () => {
    expect(parseMatchTitle("Match amical")).toEqual({ opponent: "Match amical", isHome: null });
    expect(parseMatchTitle(null)).toEqual({ opponent: "Match", isHome: null });
  });
});
