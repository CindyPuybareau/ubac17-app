import { describe, expect, it } from "vitest";
import { pickHighlightToOpen, type FeaturedHighlight } from "./featured-highlights";

function poster(id: string, createdAt: string, eventStartTime: string | null = null): FeaturedHighlight {
  return {
    id,
    title: id,
    imageUrl: "https://exemple.test/affiche.png",
    linkUrl: null,
    endDate: null,
    eventId: eventStartTime ? `evt-${id}` : null,
    eventStartTime,
    createdAt: `${createdAt}T10:00:00Z`,
  };
}

const posters = [
  poster("creneaux", "2026-11-10"),
  poster("noel-ubac", "2026-11-18", "2026-12-18T19:00:00Z"),
  poster("noel-babys", "2026-11-20"),
];
const at = (day: string) => new Date(`${day}T12:00:00Z`);

describe("pickHighlightToOpen (affiche à l'arrivée, 07/12)", () => {
  it("ouvre la plus récente pas encore vue, une à la fois", () => {
    expect(pickHighlightToOpen(posters, new Set(), at("2026-12-07"))?.id).toBe("noel-babys");
    expect(pickHighlightToOpen(posters, new Set(["noel-babys"]), at("2026-12-07"))?.id).toBe("noel-ubac");
  });

  it("« C'est noté ! » : une affiche vue ne revient jamais", () => {
    expect(pickHighlightToOpen(posters, new Set(["noel-babys", "noel-ubac"]), at("2026-12-07"))).toBeNull();
  });

  it("sans événement : seulement pendant ses 3 premières semaines", () => {
    expect(pickHighlightToOpen([posters[0]], new Set(), at("2026-11-30"))?.id).toBe("creneaux");
    expect(pickHighlightToOpen([posters[0]], new Set(), at("2026-12-07"))).toBeNull();
  });

  it("avec événement : jusqu'au jour de l'événement compris, à l'heure de Paris", () => {
    expect(pickHighlightToOpen([posters[1]], new Set(), at("2026-12-18"))?.id).toBe("noel-ubac");
    expect(pickHighlightToOpen([posters[1]], new Set(), at("2026-12-19"))).toBeNull();
  });
});
