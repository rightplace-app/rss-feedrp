import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPLET_JSON = path.resolve(HERE, "../../applet.json");
// Core's scope catalog: the rightplace-project checkout beside rightplace-applets, or RP_CORE_REPO.
const CORE_REPO = process.env.RP_CORE_REPO ?? path.resolve(HERE, "../../../../rightplace-project");
const CATALOG_JSON = path.resolve(CORE_REPO, "apps/rightplace-applet-build/catalog.json");

interface Catalog {
  scopes: { name: string }[];
}

describe("rss-feed applet.json scope manifest", () => {
  it("checks host scopes against the catalog and private RSS scopes against methods", () => {
    const applet = JSON.parse(readFileSync(APPLET_JSON, "utf8")) as {
      scopes: string[];
      methods: { permission: string }[];
    };
    const catalog = JSON.parse(readFileSync(CATALOG_JSON, "utf8")) as Catalog;
    const known = new Set(catalog.scopes.map((s) => s.name));

    // Private method permissions belong to this Applet (validateManifests).
    const permissions = new Set(applet.methods.map(method => method.permission));
    for (const scope of ["rss:read", "rss:write"]) {
      expect(permissions.has(scope)).toBe(true);
      expect(applet.scopes).toContain(scope);
      known.add(scope);
    }
    const unknown = applet.scopes.filter((s) => !known.has(s));
    expect(unknown, `Unknown scope(s) in applet.json: ${unknown.join(", ")}`).toEqual([]);
  });
});
