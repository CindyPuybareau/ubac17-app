import { describe, expect, it } from "vitest";
import { computeUnlinkedAccounts, isMinor, isSafeToDelete } from "./unlinked-accounts";

const player = (over: Record<string, unknown>) => ({
  id: "p",
  first_name: null,
  last_name: null,
  profile_id: null,
  birth_date: null,
  archived_at: null,
  registration_email: null,
  secondary_email: null,
  pending_parent_email: null,
  registration_phone: null,
  mother_phone: null,
  father_phone: null,
  other_phones: null,
  ...over,
});
const account = (over: Record<string, unknown>) => ({
  id: "a",
  first_name: null,
  last_name: null,
  phone: null,
  email: null,
  last_login_at: null,
  ...over,
});
const run = (players: ReturnType<typeof player>[], profiles: ReturnType<typeof account>[], extra: Partial<{ parentLinks: { parent_id: string; player_id: string }[]; adminEmails: string[] }> = {}) =>
  computeUnlinkedAccounts({
    players: players as never,
    profiles: profiles as never,
    parentLinks: extra.parentLinks ?? [],
    coachLinks: [],
    adminEmails: extra.adminEmails ?? [],
    excludedPlayerIds: new Set(),
  });

describe("comptes à rattacher", () => {
  it("propose la fiche de l'enfant au compte qui a le même e-mail", () => {
    const res = run(
      [player({ id: "kid", first_name: "Léo", last_name: "VIDAL", birth_date: "2014-05-01", registration_email: "Parent@Exemple.fr" })],
      [account({ id: "acc", first_name: "Marie", last_name: "Blanc", email: "parent@exemple.fr" })]
    );
    expect(res).toHaveLength(1);
    expect(res[0].suggestions[0]).toMatchObject({ playerId: "kid", kind: "parent", reason: "Même e-mail que sur la fiche" });
  });

  it("reconnaît le même téléphone, écrit autrement (+33, espaces)", () => {
    const res = run(
      [player({ id: "kid", first_name: "Léo", last_name: "VIDAL", birth_date: "2014-05-01", mother_phone: "06 12 34 56 78" })],
      [account({ id: "acc", first_name: "Marie", last_name: "Blanc", phone: "+33612345678" })]
    );
    expect(res[0].suggestions[0].reason).toBe("Même téléphone que sur la fiche");
  });

  it("un compte déjà relié est proposé seulement pour l'enfant qui lui manque (cas du 02/12)", () => {
    const res = run(
      [
        player({ id: "aine", first_name: "Tom", last_name: "VIDAL", birth_date: "2012-01-01", registration_email: "p@x.fr" }),
        player({ id: "cadet", first_name: "Zoé", last_name: "VIDAL", birth_date: "2015-01-01", registration_email: "p@x.fr" }),
      ],
      [account({ id: "acc", email: "p@x.fr" })],
      { parentLinks: [{ parent_id: "acc", player_id: "aine" }] }
    );
    expect(res[0].alreadyLinked).toBe(true);
    expect(res[0].suggestions.map((s) => s.playerId)).toEqual(["cadet"]);
  });

  it("jamais de proposition par le seul nom pour un compte déjà relié", () => {
    const res = run(
      [player({ id: "kid", first_name: "Zoé", last_name: "VIDAL", birth_date: "2015-01-01" })],
      [account({ id: "acc", first_name: "Paul", last_name: "VIDAL" })],
      { parentLinks: [{ parent_id: "acc", player_id: "autre" }] }
    );
    expect(res).toEqual([]);
  });

  it("ignore les membres du Bureau", () => {
    const res = run(
      [player({ id: "kid", last_name: "VIDAL", birth_date: "2014-01-01", registration_email: "bureau@x.fr" })],
      [account({ id: "acc", email: "Bureau@x.fr" })],
      { adminEmails: ["bureau@x.fr"] }
    );
    expect(res).toEqual([]);
  });
});

describe("suppression d'un compte en double", () => {
  it("jamais quand la fiche est celle d'un enfant, ni quand ce compte sert encore (cas du 12/11)", () => {
    expect(isSafeToDelete("2026-12-01", { childFiche: true, lastLoginAt: null })).toBe(false);
    expect(isSafeToDelete("2026-12-01", { childFiche: false, lastLoginAt: "2026-08-01" })).toBe(false);
    expect(isSafeToDelete("2026-12-01", { childFiche: false, lastLoginAt: null })).toBe(false);
  });

  it("oui pour un compte jamais utilisé, ou moins récent que l'autre", () => {
    expect(isSafeToDelete(null, { childFiche: false, lastLoginAt: "2026-12-01" })).toBe(true);
    expect(isSafeToDelete("2026-08-01", { childFiche: false, lastLoginAt: "2026-12-01" })).toBe(true);
  });
});

describe("mineur", () => {
  it("se calcule au jour près", () => {
    const today = new Date(2026, 11, 13);
    expect(isMinor("2008-12-14", today)).toBe(true);
    expect(isMinor("2008-12-13", today)).toBe(false);
    expect(isMinor(null, today)).toBe(false);
  });
});
