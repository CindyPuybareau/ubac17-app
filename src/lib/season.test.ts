import { describe, expect, it } from "vitest";
import { getCurrentSeasonLabel, getCurrentSeasonStartYear } from "./season";

describe("saison en cours (bascule au 1er juillet, heure de Paris)", () => {
  it("de juillet à décembre : la saison commence cette année", () => {
    expect(getCurrentSeasonStartYear(new Date("2026-12-07T12:00:00Z"))).toBe(2026);
    expect(getCurrentSeasonLabel(new Date("2026-09-01T12:00:00Z"))).toBe("2026-2027");
  });

  it("de janvier à juin : la saison a commencé l'année d'avant", () => {
    expect(getCurrentSeasonStartYear(new Date("2027-03-15T12:00:00Z"))).toBe(2026);
  });

  it("bascule à minuit heure de Paris, pas à minuit UTC (audit du 31/08)", () => {
    // 30 juin 22h30 UTC = 1er juillet 0h30 à Paris : nouvelle saison.
    expect(getCurrentSeasonStartYear(new Date("2027-06-30T22:30:00Z"))).toBe(2027);
    expect(getCurrentSeasonStartYear(new Date("2027-06-30T21:30:00Z"))).toBe(2026);
  });
});
