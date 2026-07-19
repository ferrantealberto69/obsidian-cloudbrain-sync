import { describe, it, expect } from "vitest";
import { sha256Hex, computeDelta } from "./client";

describe("sha256Hex", () => {
  it("matches server compute_sha256 for utf-8 content", async () => {
    // sha256("ciao") esadecimale, identico a hashlib.sha256("ciao".encode()).hexdigest()
    expect(await sha256Hex("ciao")).toBe(
      "b133a0c0e9bee3be20163d2ad31d6248db292aa6dcb1ee087a2aa50e0fc75ae2"
    );
  });
});

describe("computeDelta", () => {
  it("splits into upserts (new/changed) and deletes (server-only)", () => {
    const local = { "a.md": "h1", "b.md": "h2new" };
    const known = [{ path: "b.md", hash: "h2old" }, { path: "c.md", hash: "h3" }];
    const d = computeDelta(local, known);
    expect(d.upsert.sort()).toEqual(["a.md", "b.md"]); // a nuovo, b cambiato
    expect(d.delete).toEqual(["c.md"]);                 // c non più locale
  });

  it("resync identico → nessun upsert, nessun delete", () => {
    const local = { "a.md": "h1" };
    const known = [{ path: "a.md", hash: "h1" }];
    const d = computeDelta(local, known);
    expect(d.upsert).toEqual([]);
    expect(d.delete).toEqual([]);
  });
});
