import { describe, expect, it } from "vitest";
import { chunkedQuery, chunkIds, POSTGREST_MAX_ROWS, runBatched } from "./batch";

describe("chunkIds", () => {
  it("découpe en tranches sans rien perdre", () => {
    const ids = Array.from({ length: 320 }, (_, i) => String(i));
    const chunks = chunkIds(ids, 150);
    expect(chunks.map((c) => c.length)).toEqual([150, 150, 20]);
    expect(chunks.flat()).toEqual(ids);
  });
});

describe("chunkedQuery (limite des 1000 lignes, bug du 30/11)", () => {
  it("redécoupe une tranche pleine pour ne perdre aucune ligne", async () => {
    // Chaque id renvoie 300 lignes : 10 ids = 3000 lignes, bien au-delà
    // de ce que la base renvoie en une fois.
    const rowsPerId = 300;
    const ids = Array.from({ length: 10 }, (_, i) => `evt${i}`);
    const { data, errors } = await chunkedQuery(ids, 10, async (chunk) => {
      const all = chunk.flatMap((id) => Array.from({ length: rowsPerId }, (_, n) => `${id}-${n}`));
      return { data: all.slice(0, POSTGREST_MAX_ROWS), error: null };
    });
    expect(errors).toEqual([]);
    expect(data).toHaveLength(ids.length * rowsPerId);
  });

  it("garde l'ordre des tranches et remonte les erreurs sans planter", async () => {
    const { data, errors } = await chunkedQuery(["a", "b", "c"], 1, async (chunk) =>
      chunk[0] === "b" ? { data: null, error: "panne" } : { data: [chunk[0]], error: null }
    );
    expect(data).toEqual(["a", "c"]);
    expect(errors).toEqual(["panne"]);
  });
});

describe("runBatched (jamais trop de requêtes en même temps)", () => {
  it("respecte le plafond et rend les résultats dans l'ordre", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const task = (value: number) => async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return value;
    };
    const results = await runBatched([task(1), task(2), task(3), task(4), task(5)], 2);
    expect(results).toEqual([1, 2, 3, 4, 5]);
    expect(maxInFlight).toBe(2);
  });
});
