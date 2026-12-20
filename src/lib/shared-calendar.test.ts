import { describe, expect, it } from "vitest";
import { filterSharedEvents, isValidShareCode, toSharedEvents, type SharedEventRow } from "./shared-calendar";

const teams = [
  { id: "u13", name: "U13M", category: "U13" },
  { id: "u15", name: "U15F", category: "U15" },
];

function row(over: Partial<SharedEventRow>): SharedEventRow {
  return {
    id: "e1",
    title: "Entraînement",
    event_type: "TRAINING",
    is_home: null,
    location: null,
    salle: "Angoulins",
    away_venue_address: null,
    start_time: "2026-12-21T17:00:00Z",
    end_time: null,
    team_id: "u13",
    target_team_ids: null,
    target_profile_ids: null,
    restricted_audience: null,
    team_score: null,
    opponent_score: null,
    cancelled_at: null,
    ...over,
  };
}
const ids = (rows: SharedEventRow[]) => toSharedEvents(rows, teams).map((e) => e.id);

describe("ce qui sort du club", () => {
  it("montre matchs, entraînements, tournois et événements tout le club", () => {
    expect(
      ids([
        row({ id: "training" }),
        row({ id: "match", event_type: "MATCH", title: "vs Rochefort" }),
        row({ id: "friendly", event_type: "FRIENDLY" }),
        row({ id: "tournament", event_type: "TOURNAMENT" }),
        row({ id: "club", event_type: "OTHER", title: "Noël", team_id: null, target_profile_ids: [] }),
      ])
    ).toEqual(["training", "match", "friendly", "tournament", "club"]);
  });

  it("garde en interne réunions, types inconnus, publics restreints et personnes ciblées", () => {
    expect(
      ids([
        row({ event_type: "REUNION", team_id: null }),
        row({ event_type: "NOUVEAU" }),
        row({ event_type: null }),
        row({ event_type: "OTHER", team_id: null, restricted_audience: "COACHS" }),
        row({ event_type: "OTHER", team_id: null, target_profile_ids: ["p1"] }),
      ])
    ).toEqual([]);
  });

  it("écarte l'équipe démo et les matchs exempts", () => {
    expect(
      ids([
        row({ team_id: "demo" }),
        row({ team_id: null, target_team_ids: ["demo"] }),
        row({ event_type: "MATCH", title: "vs Exempt" }),
      ])
    ).toEqual([]);
  });

  it("ne cite que les vraies équipes d'un événement à plusieurs équipes", () => {
    const [event] = toSharedEvents([row({ team_id: null, target_team_ids: ["u13", "demo", "u15"] })], teams);
    expect(event.teamName).toBe("U13M, U15F");
    expect(event.targetTeamIds).toEqual(["u13", "u15"]);
  });

  it("n'envoie jamais une colonne en plus, même si la base en renvoie", () => {
    const extra = { ...row({}), notes: "Appeler Jeanne", cancelled_reason: "Jeanne malade", emarque_code: "1234" };
    expect(JSON.stringify(toSharedEvents([extra], teams))).not.toMatch(/Jeanne|1234/);
  });
});

describe("filtres", () => {
  const events = toSharedEvents(
    [
      row({ id: "t13" }),
      row({ id: "m15", event_type: "MATCH", title: "vs Saintes", team_id: "u15" }),
      row({ id: "plateau", event_type: "TOURNAMENT" }),
      row({ id: "noel", event_type: "OTHER", title: "Noël", team_id: null }),
    ],
    teams
  );
  const filtered = (kind: "all" | "matches" | "trainings" | "club", teamIds: string[] | null) =>
    filterSharedEvents(events, { kind, teamIds }).map((e) => e.id);

  it("par type", () => {
    expect(filtered("all", null)).toHaveLength(4);
    expect(filtered("matches", null)).toEqual(["m15", "plateau"]);
    expect(filtered("trainings", null)).toEqual(["t13"]);
    expect(filtered("club", null)).toEqual(["noel"]);
  });

  it("par équipe, en gardant les événements tout le club", () => {
    expect(filtered("all", ["u15"])).toEqual(["m15", "noel"]);
  });
});

describe("code du lien", () => {
  it("refuse tout ce qui n'est pas un code complet", () => {
    expect(isValidShareCode("3f2504e0-4f89-41d3-9a0c-0305e82c3301")).toBe(true);
    expect(isValidShareCode("")).toBe(false);
    expect(isValidShareCode("3f2504e0")).toBe(false);
    expect(isValidShareCode("3f2504e0-4f89-41d3-9a0c-0305e82c3301' or 1=1")).toBe(false);
  });
});
