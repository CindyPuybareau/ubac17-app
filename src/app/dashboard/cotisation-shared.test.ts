import { describe, expect, it } from "vitest";
import type { AdminCotisation } from "./page";
import {
  balanceDue,
  computeStatus,
  due,
  gapToCheck,
  paymentModeExtra,
  paymentModeTags,
  relanceTemplateKeyFor,
  renderRelanceTemplate,
  statutAfterAmounts,
} from "./cotisation-shared";

function cotisation(over: Partial<AdminCotisation> = {}): AdminCotisation {
  return {
    id: "c1",
    saison: "2026-2027",
    prix: 160,
    remise: 0,
    paiement: 0,
    statut: null,
    mode_paiement: null,
    playerName: "Ana MARTIN",
    firstName: "ana",
    lastName: "martin",
    category: "U13F",
    playerId: "p1",
    isGuest: false,
    membershipType: null,
    fbiStatus: null,
    collecteId: null,
    collecteType: null,
    collecteName: null,
    payments: [],
    createdAt: null,
    addedManually: false,
    ...over,
  } as AdminCotisation;
}

describe("montants", () => {
  it("dû = prix moins remise, jamais négatif, arrondi au centime", () => {
    expect(due(cotisation({ prix: 160, remise: 30 }))).toBe(130);
    expect(due(cotisation({ prix: 50, remise: 80 }))).toBe(0);
    expect(due(cotisation({ prix: 100.1, remise: 0.2 }))).toBe(99.9);
  });

  it("reste à encaisser = dû moins déjà payé", () => {
    expect(balanceDue(cotisation({ paiement: 100 }))).toBe(60);
    expect(balanceDue(cotisation({ paiement: 200 }))).toBe(0);
  });

  it("« Payé (-) » du Bureau : rien à encaisser, l'écart reste « à vérifier »", () => {
    const c = cotisation({ statut: "PAYE_A_VERIFIER", paiement: 140 });
    expect(balanceDue(c)).toBe(0);
    expect(gapToCheck(c)).toBe(20);
    expect(gapToCheck(cotisation({ paiement: 140 }))).toBe(0);
  });
});

describe("statut affiché", () => {
  it("se déduit des montants", () => {
    expect(computeStatus(cotisation({ paiement: 0 }))).toBe("EN_ATTENTE");
    expect(computeStatus(cotisation({ paiement: 50 }))).toBe("PARTIEL");
    expect(computeStatus(cotisation({ paiement: 160 }))).toBe("PAYE");
    expect(computeStatus(cotisation({ prix: 160, remise: 160 }))).toBe("PAYE");
  });

  it("« Offert » gagne toujours, même sans paiement", () => {
    expect(computeStatus(cotisation({ statut: "OFFERT" }))).toBe("OFFERT");
  });

  it("« Payé (-) » s'affiche Payé", () => {
    expect(computeStatus(cotisation({ statut: "PAYE_A_VERIFIER", paiement: 10 }))).toBe("PAYE");
  });

  it("un recalcul de montants n'efface jamais « Offert » ni « Payé (-) »", () => {
    expect(statutAfterAmounts(cotisation({ statut: "OFFERT" }), 0, 160)).toBe("OFFERT");
    expect(statutAfterAmounts(cotisation({ statut: "PAYE_A_VERIFIER" }), 100, 160)).toBe("PAYE_A_VERIFIER");
    expect(statutAfterAmounts(cotisation({ statut: "PAYE_A_VERIFIER" }), 160, 160)).toBe("PAYE");
    expect(statutAfterAmounts(cotisation(), 20, 160)).toBe("EN_ATTENTE");
  });
});

describe("relances", () => {
  it("choisit le bon courrier, jamais une relance pour un offert", () => {
    expect(relanceTemplateKeyFor(cotisation())).toBe("EN_ATTENTE");
    expect(relanceTemplateKeyFor(cotisation({ paiement: 60 }))).toBe("PARTIEL");
    expect(relanceTemplateKeyFor(cotisation({ statut: "OFFERT" }))).toBe("PAYE");
  });

  it("remplit le courrier avec les bons montants, à la française", () => {
    const text = renderRelanceTemplate("{prenom} {nom} : {tarif} €, payé {paye} €, reste {solde} €", cotisation({ prix: 1250.5, paiement: 1000 }));
    expect(text.replace(/ | /g, " ")).toBe("Ana MARTIN : 1 250,50 €, payé 1 000,00 €, reste 250,50 €");
  });
});

describe("modes de paiement saisis à la main dans le fichier", () => {
  it("reconnaît les modes, sans réécrire le texte", () => {
    expect(paymentModeTags("HelloAsso + CS")).toEqual(["HelloAsso", "Coupon Sport ANCV"]);
    expect(paymentModeTags("Chèque LCL *2")).toEqual(["Chèque"]);
    expect(paymentModeTags("Espèces @Bettina")).toEqual(["Espèces"]);
    expect(paymentModeTags("Pass'Sport")).toEqual(["Pass Sport"]);
  });

  it("l'ancien choix « Pass Sport / ANCV » est signalé à préciser, pas compté au hasard", () => {
    expect(paymentModeTags("Pass Sport / ANCV")).toEqual(["Pass Sport ou ANCV ?"]);
  });

  it("un texte inconnu devient « Autre », un texte vide rien du tout", () => {
    expect(paymentModeTags("Troc")).toEqual(["Autre"]);
    expect(paymentModeTags("  ")).toEqual([]);
  });

  it("garde le détail utile (banque, personne), pas les modes déjà en pastilles", () => {
    expect(paymentModeExtra("HelloAsso + CS")).toBe("");
    expect(paymentModeExtra("Espèces @Bettina")).toBe("Espèces @Bettina");
  });
});
