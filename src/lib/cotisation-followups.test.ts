import { describe, expect, it } from "vitest";
import { parseAidsFromFile, parseRefundFromFile } from "./cotisation-followups";

describe("aides lues dans le fichier du Bureau", () => {
  it("lit les codes Pass'Sport et Coupon Sport et leur statut commun", () => {
    expect(parseAidsFromFile("PS: 26-nfll-pced", "Enregistré (14)")).toEqual([
      { kind: "PASS_SPORT", code: "26-NFLL-PCED", status: "DECLAREE", batch: "14" },
    ]);
  });

  it("un n° de lot par code quand il y en a autant", () => {
    const aids = parseAidsFromFile("CS: 83F51G58 / CS: 4DR7RF53", "Enregistré (11 et 12)");
    expect(aids.map((a) => [a.code, a.batch])).toEqual([
      ["83F51G58", "11"],
      ["4DR7RF53", "12"],
    ]);
  });

  it("un statut par type d'aide", () => {
    const aids = parseAidsFromFile("CS:CTRNB24T / PS: 26-VQHM-LDDG", "CS: Enregistré (5) / PS: Reçu");
    expect(aids.map((a) => [a.kind, a.status, a.batch])).toEqual([
      ["ANCV", "DECLAREE", "5"],
      ["PASS_SPORT", "RECUE", null],
    ]);
  });

  it("sans code : aucune aide inventée", () => {
    expect(parseAidsFromFile("rien", "Enregistré")).toEqual([]);
    expect(parseAidsFromFile(null, null)).toEqual([]);
  });
});

describe("remboursements lus dans le fichier du Bureau", () => {
  it("fait ou à faire, montant à la virgule, RIB", () => {
    expect(parseRefundFromFile("Fait: 20€ (FT)")).toEqual({ amount: 20, status: "FAIT", ribReceived: true, reason: "FT" });
    expect(parseRefundFromFile("A faire: 30€ (RIB ok)")).toEqual({ amount: 30, status: "A_FAIRE", ribReceived: true, reason: null });
    expect(parseRefundFromFile("A faire: 15€ (attente RIB)")).toEqual({ amount: 15, status: "A_FAIRE", ribReceived: false, reason: null });
    expect(parseRefundFromFile("A faire: 162,09")?.amount).toBe(162.09);
  });

  it("ignore un texte vide, illisible ou un montant nul", () => {
    expect(parseRefundFromFile("")).toBeNull();
    expect(parseRefundFromFile("on verra")).toBeNull();
    expect(parseRefundFromFile("A faire: 0€")).toBeNull();
  });
});
