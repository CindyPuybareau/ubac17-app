import { describe, expect, it } from "vitest";
import { countsInWholeClubEvent, isWholeClubEvent } from "./event-audience";

const clubEvent = { teamId: null, targetTeamIds: null, targetProfileIds: null, eventType: "OTHER" };

describe("isWholeClubEvent", () => {
  it("reconnaît un événement tout le club (ex. le Noël de l'UBAC)", () => {
    expect(isWholeClubEvent(clubEvent)).toBe(true);
    expect(isWholeClubEvent({ ...clubEvent, targetTeamIds: [], targetProfileIds: [] })).toBe(true);
  });

  it("refuse un événement d'une équipe ou d'équipes ciblées", () => {
    expect(isWholeClubEvent({ ...clubEvent, teamId: "u13f" })).toBe(false);
    expect(isWholeClubEvent({ ...clubEvent, targetTeamIds: ["u13f", "u15m"] })).toBe(false);
  });

  it("refuse une consigne pour des personnes précises (« À faire »)", () => {
    expect(isWholeClubEvent({ ...clubEvent, targetProfileIds: ["parent-1"] })).toBe(false);
  });

  it("refuse une réunion et un entraînement", () => {
    expect(isWholeClubEvent({ ...clubEvent, eventType: "REUNION" })).toBe(false);
    expect(isWholeClubEvent({ ...clubEvent, eventType: "TRAINING" })).toBe(false);
  });
});

describe("countsInWholeClubEvent", () => {
  it("compte un joueur d'une vraie équipe", () => {
    expect(countsInWholeClubEvent({ archived: false, teamIsDemo: [false] })).toBe(true);
  });

  it("compte un dirigeant ou un coach sans équipe de joueur (cas Christian, 07/12)", () => {
    expect(countsInWholeClubEvent({ archived: false, teamIsDemo: [] })).toBe(true);
  });

  it("ne compte pas une fiche sans équipe archivée", () => {
    expect(countsInWholeClubEvent({ archived: true, teamIsDemo: [] })).toBe(false);
  });

  it("ne compte jamais une fiche uniquement dans l'équipe démo (19/11)", () => {
    expect(countsInWholeClubEvent({ archived: false, teamIsDemo: [true] })).toBe(false);
    expect(countsInWholeClubEvent({ archived: false, teamIsDemo: [true, true] })).toBe(false);
  });

  it("compte une fiche à la fois démo et dans une vraie équipe", () => {
    expect(countsInWholeClubEvent({ archived: false, teamIsDemo: [true, false] })).toBe(true);
  });
});
