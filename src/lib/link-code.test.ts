import { describe, expect, it } from "vitest";
import { isLinkCode, publicLink } from "./link-code";

const CODE = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("liens privés", () => {
  it("n'accepte qu'un code complet", () => {
    expect(isLinkCode(CODE)).toBe(true);
    expect(isLinkCode(CODE.toUpperCase())).toBe(true);
    for (const wrong of ["", "view", "3f2504e0", `${CODE}x`, `${CODE}' or 1=1`, `../${CODE}`, null, undefined, [CODE]]) {
      expect(isLinkCode(wrong)).toBe(false);
    }
  });

  it("donne toujours l'adresse du vrai site, même copié en local", () => {
    expect(publicLink(`/enfant/${CODE}`)).toBe(`https://ubac17-app.vercel.app/enfant/${CODE}`);
  });
});
