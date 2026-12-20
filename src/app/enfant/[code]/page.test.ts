import { beforeEach, describe, expect, it, vi } from "vitest";

// Le parcours "je rouvre mon lien" (20/12) : connecté -> son espace, lien
// gardé dans l'adresse ; base en panne -> jamais "demande à un parent".
const state = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  rpc: { data: null as unknown, error: null as unknown },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (state.cookie ? { value: state.cookie } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ rpc: async () => state.rpc }) }));
vi.mock("next/image", () => ({ default: () => null }));

import LinkRetry from "@/components/link-retry";
import { signChildSession } from "@/lib/child-session";
import ChildLoginPage from "./page";

const CODE = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const open = (code: string) => ChildLoginPage({ params: Promise.resolve({ code }) });

beforeEach(() => {
  process.env.CHILD_SESSION_SECRET = "secret-de-test";
  state.cookie = undefined;
  state.rpc = { data: [], error: null };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("ouverture du lien enfant", () => {
  it("déjà connecté : va dans son espace sans dépendre de la base, en gardant son lien", async () => {
    state.cookie = signChildSession("enfant-1").token;
    state.rpc = { data: null, error: { message: "base en panne" } };
    await expect(open(CODE)).rejects.toThrow(`REDIRECT /enfant/view?lien=${CODE}`);
    await expect(open("nimporte")).rejects.toThrow(/REDIRECT \/enfant\/view$/);
  });

  it("base en panne : page d'attente, pas un lien refusé", async () => {
    state.rpc = { data: null, error: { message: "base en panne" } };
    expect((await open(CODE)).type).toBe(LinkRetry);
  });

  it("base qui répond : jamais la page d'attente", async () => {
    state.rpc = { data: [{ id: "1", first_name: "Jeanne" }], error: null };
    expect((await open(CODE)).type).not.toBe(LinkRetry);
    expect((await open("nimporte")).type).not.toBe(LinkRetry);
  });
});
