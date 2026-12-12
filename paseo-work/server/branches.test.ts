import { describe, expect, it } from "vitest";

import { createBranchLister, parseRefs, type BranchPaseo } from "./branches.ts";

const paseo = (entries: object[]): BranchPaseo & { asked: unknown[] } => {
  const asked: unknown[] = [];
  return {
    asked,
    workspaces: {
      async list(options) {
        asked.push(options);
        return { entries } as Awaited<ReturnType<BranchPaseo["workspaces"]["list"]>>;
      },
    },
  };
};

describe("parseRefs", () => {
  it("reads local and remote branches, dropping the remote's name and HEAD", () => {
    expect(
      parseRefs(
        [
          "refs/heads/main",
          "refs/heads/feature/x",
          "refs/remotes/origin/HEAD",
          "refs/remotes/origin/WRK-3-old",
          "refs/remotes/upstream/team/y",
          "",
        ].join("\n"),
      ),
    ).toEqual(["main", "feature/x", "WRK-3-old", "team/y"]);
  });
});

describe("createBranchLister", () => {
  it("unions git's branches in the project root with the workspaces' branches", async () => {
    const api = paseo([
      { projectRootPath: "/src/repo", branch: "main" },
      { projectRootPath: "/src/repo", branch: "WRK-3-a" },
      { projectRootPath: "/src/repo", branch: null },
    ]);
    const calls: { args: string[]; cwd: string }[] = [];
    const list = createBranchLister(api, async (args, cwd) => {
      calls.push({ args, cwd });
      return "refs/heads/main\nrefs/remotes/origin/WRK-3-b\n";
    });
    expect((await list("p1")).sort()).toEqual(["WRK-3-a", "WRK-3-b", "main"]);
    expect(api.asked).toEqual([{ filter: { projectId: "p1" }, page: { limit: 200 } }]);
    expect(calls).toEqual([
      {
        args: ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"],
        cwd: "/src/repo",
      },
    ]);
  });

  it("still answers with the workspaces' branches when git fails", async () => {
    const list = createBranchLister(
      paseo([{ projectRootPath: "/x", branch: "main" }]),
      async () => {
        throw new Error("git: not found");
      },
    );
    expect(await list("p1")).toEqual(["main"]);
  });

  it("does not run git with no project root", async () => {
    let ran = false;
    const list = createBranchLister(paseo([{ branch: "main" }]), async () => {
      ran = true;
      return "";
    });
    expect(await list("p1")).toEqual(["main"]);
    expect(ran).toBe(false);
  });
});
