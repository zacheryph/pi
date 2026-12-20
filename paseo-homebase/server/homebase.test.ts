import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createProject,
  homebaseDirectory,
  readHomebase,
  readProject,
  setUpHomebase,
  slugOf,
  workspaceStart,
} from "./homebase.ts";

let root: string;
let base: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homebase-"));
  base = join(root, "homebase");
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("homebaseDirectory", () => {
  it("takes absolute paths and the user's home", () => {
    expect(homebaseDirectory("~/homebase", "/home/me")).toBe("/home/me/homebase");
    expect(homebaseDirectory("~", "/home/me")).toBe("/home/me");
    expect(homebaseDirectory("/srv/base/", "/home/me")).toBe("/srv/base");
    expect(() => homebaseDirectory("homebase", "/home/me")).toThrow(/absolute/);
  });
});

describe("readProject", () => {
  it("reads the name, purpose, repositories and status", () => {
    const guide = `# Storefront

The shop and its checkout.

Status: parked

## Repos

- ~/src/shop: the web app
- \`~/src/shop api\` the HTTP service
- https://example.com/infra.git

## Notes

- not a repo
`;
    expect(readProject("storefront", "/p/storefront", guide)).toEqual({
      slug: "storefront",
      directory: "/p/storefront",
      name: "Storefront",
      purpose: "The shop and its checkout.",
      repos: ["~/src/shop", "~/src/shop api", "https://example.com/infra.git"],
      parked: true,
    });
  });

  it("goes by the directory's name without a guide", () => {
    expect(readProject("shop", "/p/shop")).toMatchObject({
      name: "shop",
      purpose: "",
      repos: [],
      parked: false,
    });
  });
});

describe("Homebase", () => {
  it("is not ready, and nothing is written, until it is set up", async () => {
    expect(await readHomebase(base)).toEqual({ directory: base, ready: false, projects: [] });
    await expect(stat(base)).rejects.toThrow();
    await expect(createProject(base, { name: "Shop", purpose: "" })).rejects.toThrow(/set up/);
  });

  it("keeps what is already there", async () => {
    await mkdir(join(base, "projects", "shop"), { recursive: true });
    await writeFile(join(base, "AGENTS.md"), "mine");
    const { ready, projects } = await setUpHomebase(base);
    expect(ready).toBe(true);
    expect(projects.map(({ slug }) => slug)).toEqual(["shop"]);
    expect(await readFile(join(base, "AGENTS.md"), "utf8")).toBe("mine");
    expect((await stat(join(base, ".git"))).isDirectory()).toBe(true);
  });

  it("creates projects it then reads back, active ones first", async () => {
    await setUpHomebase(base);
    const shop = await createProject(base, { name: "Store front!", purpose: "The\nshop." });
    expect(shop).toMatchObject({ slug: "store-front", name: "Store front!", purpose: "The shop." });
    const bare = await createProject(base, { name: "Attic", purpose: "" });
    expect(bare).toMatchObject({ purpose: "", repos: [], parked: false });
    const guide = join(bare.directory, "AGENTS.md");
    await writeFile(guide, (await readFile(guide, "utf8")).replace("active", "parked"));
    const { projects } = await readHomebase(base);
    expect(projects.map(({ slug, parked }) => [slug, parked])).toEqual([
      ["store-front", false],
      ["attic", true],
    ]);
    await expect(createProject(base, { name: "store FRONT", purpose: "" })).rejects.toThrow(
      /already/,
    );
  });

  it("starts workspaces only in Homebase and its projects", async () => {
    await setUpHomebase(base);
    const { directory } = await createProject(base, { name: "Shop", purpose: "" });
    expect(await workspaceStart(base, null)).toEqual({ path: base, name: "Homebase" });
    expect(await workspaceStart(base, "shop")).toEqual({ path: directory, name: "Shop" });
    await expect(workspaceStart(base, "../..")).rejects.toThrow(/no project/);
  });
});

describe("slugOf", () => {
  it("makes a directory name", () => {
    expect(slugOf("Kafka  access!")).toBe("kafka-access");
    expect(slugOf("Café №2")).toBe("cafe-no2");
    expect(slugOf("../../etc")).toBe("etc");
    expect(slugOf("🙂")).toBe("");
  });
});
