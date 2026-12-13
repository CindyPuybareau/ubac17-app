import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tests des règles de l'appli (audit du 13/12) : `npm test`.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["src/**/*.test.ts"],
    // Dates des tests à l'heure de Paris, comme les utilisateurs.
    env: { TZ: "Europe/Paris" },
  },
});
