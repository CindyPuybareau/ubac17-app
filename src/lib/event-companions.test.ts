import { describe, expect, it } from "vitest";
import { groupByFamily } from "./event-companions";

const sorted = (groups: string[][]) => groups.map((g) => [...g].sort()).sort((a, b) => a[0].localeCompare(b[0]));

describe("groupByFamily (accompagnants comptés une fois par famille)", () => {
  it("regroupe frères et sœurs qui partagent un parent", () => {
    const groups = groupByFamily(["leonie", "raphael", "tom"], [
      { parent_id: "cindy", player_id: "leonie" },
      { parent_id: "cindy", player_id: "raphael" },
      { parent_id: "autre", player_id: "tom" },
    ]);
    expect(sorted(groups)).toEqual([["leonie", "raphael"], ["tom"]]);
  });

  it("relie de proche en proche (deux parents, enfants de lits différents)", () => {
    const groups = groupByFamily(["a", "b", "c"], [
      { parent_id: "p1", player_id: "a" },
      { parent_id: "p1", player_id: "b" },
      { parent_id: "p2", player_id: "b" },
      { parent_id: "p2", player_id: "c" },
    ]);
    expect(sorted(groups)).toEqual([["a", "b", "c"]]);
  });

  it("un adulte sans parent rattaché forme sa propre famille", () => {
    expect(groupByFamily(["christian"], [])).toEqual([["christian"]]);
  });

  it("ignore les liens vers des personnes absentes de la liste", () => {
    const groups = groupByFamily(["a"], [{ parent_id: "p", player_id: "absent" }, { parent_id: "p", player_id: "a" }]);
    expect(groups).toEqual([["a"]]);
  });
});
