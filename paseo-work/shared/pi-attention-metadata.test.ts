import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { readPiAttention } from "./pi-attention-metadata.ts";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)));

describe("the pi.attention contract", () => {
  it("is a byte-identical copy of Personal Pi's", () => {
    const ours = read("./pi-attention-metadata.ts");
    const theirs = read("../../paseo-pi/shared/pi-attention-metadata.ts");
    expect(ours.equals(theirs)).toBe(true);
  });

  it("reads version 1 and ignores any other", () => {
    const value = { version: 1, total: 0, items: [] };
    expect(readPiAttention({ "pi.attention": value })).toEqual(value);
    expect(readPiAttention({ "pi.attention": { ...value, version: 2 } })).toBeNull();
    expect(readPiAttention(undefined)).toBeNull();
  });
});
