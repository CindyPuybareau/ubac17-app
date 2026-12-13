import { describe, expect, it } from "vitest";
import {
  buildAbsentPlayers,
  buildCompanionsByPlayer,
  buildPendingPlayers,
  buildPresentPlayers,
  buildRsvpCounts,
  buildRsvpStatusByEvent,
  findNextEventIdByTeamId,
} from "./attendance";

const roster = [
  { id: "ana", first_name: "Ana", last_name: "MARTIN" },
  { id: "bob", first_name: "Bob", last_name: "DURAND" },
  { id: "cid", first_name: "Cid", last_name: "PETIT" },
  { id: "dan", first_name: "Dan", last_name: "ROUX" },
];
const statuses = buildRsvpStatusByEvent([
  { event_id: "noel", player_id: "ana", status: "PRESENT", companions: 2 },
  { event_id: "noel", player_id: "bob", status: "ABSENT", companions: 3 },
  { event_id: "noel", player_id: "cid", status: "LATE" },
  { event_id: "noel", player_id: "hors-effectif", status: "PRESENT", companions: 5 },
  { event_id: "autre", player_id: "dan", status: "PRESENT" },
]);

describe("compteurs de présences", () => {
  it("compte présents, absents, en retard et en attente sur l'effectif de l'événement", () => {
    expect(buildRsvpCounts(statuses, "noel", roster)).toEqual({ present: 1, absent: 1, late: 1, pending: 1 });
  });

  it("une réponse hors effectif ne gonfle jamais les compteurs", () => {
    expect(buildRsvpCounts(statuses, "noel", roster.slice(0, 1))).toEqual({ present: 1, absent: 0, late: 0, pending: 0 });
  });

  it("un événement sans aucune réponse : tout le monde en attente", () => {
    expect(buildRsvpCounts(statuses, "inconnu", roster)).toEqual({ present: 0, absent: 0, late: 0, pending: 4 });
  });

  it("ne mélange jamais les réponses de deux événements", () => {
    expect(buildPresentPlayers(statuses, "noel", roster).map((p) => p.id)).toEqual(["ana"]);
    expect(buildPresentPlayers(statuses, "autre", roster).map((p) => p.id)).toEqual(["dan"]);
  });
});

describe("listes de noms", () => {
  it("présents, absents et en attente, chacun dans sa liste", () => {
    expect(buildPresentPlayers(statuses, "noel", roster)).toEqual([{ id: "ana", firstName: "Ana", lastName: "MARTIN" }]);
    expect(buildAbsentPlayers(statuses, "noel", roster).map((p) => p.id)).toEqual(["bob"]);
    // En retard a répondu : il n'est pas "en attente".
    expect(buildPendingPlayers(statuses, "noel", roster).map((p) => p.id)).toEqual(["dan"]);
  });
});

describe("accompagnants", () => {
  it("seulement ceux des présents, jamais ceux d'un absent", () => {
    expect(buildCompanionsByPlayer(statuses, "noel")).toEqual({ ana: 2, "hors-effectif": 5 });
  });

  it("limités à l'effectif quand il est donné (ce qu'un compte a le droit de voir)", () => {
    expect(buildCompanionsByPlayer(statuses, "noel", roster)).toEqual({ ana: 2 });
  });
});

describe("prochain événement de chaque équipe", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const ev = (id: string, team: string, day: string, extra: Partial<{ title: string; event_type: string; cancelled_at: string }> = {}) => ({
    id,
    start_time: `${day}T18:00:00Z`,
    teams: { id: team },
    title: extra.title ?? "Entraînement",
    event_type: extra.event_type ?? "TRAINING",
    cancelled_at: extra.cancelled_at ?? null,
  });

  it("le premier à venir, en sautant le passé, l'annulé et le match exempt", () => {
    const next = findNextEventIdByTeamId(
      [
        ev("passe", "u13", "2026-12-08"),
        ev("annule", "u13", "2026-12-11", { cancelled_at: "2026-12-01T00:00:00Z" }),
        ev("exempt", "u13", "2026-12-12", { title: "vs Exempt", event_type: "MATCH" }),
        ev("bon", "u13", "2026-12-15"),
        ev("plus-tard", "u13", "2026-12-17"),
        ev("u15", "u15", "2026-12-16"),
      ],
      now
    );
    expect(Object.fromEntries(next)).toEqual({ u13: "bon", u15: "u15" });
  });
});
