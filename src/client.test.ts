import { describe, it, expect } from "vitest";
import { sha256Hex, computeDelta, isDenied, isIgnored, parseIgnore, DEFAULT_IGNORE } from "./client";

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

describe("parseIgnore", () => {
  it("spezza per virgola, trimma, scarta i vuoti", () => {
    expect(parseIgnore(" a/,  b ,, c/ ")).toEqual(["a/", "b", "c/"]);
  });
});

describe("isIgnored", () => {
  const globs = parseIgnore(DEFAULT_IGNORE);

  it("ignora una cartella ANNIDATA (il caso che il vecchio startsWith mancava)", () => {
    // Prima `venv/` (prefix match) NON escludeva questo path perché non inizia con venv/.
    expect(isIgnored("progetti/wapower/venv/lib/site-packages/x/README.md", globs)).toBe(true);
    expect(isIgnored("a/b/node_modules/pkg/README.md", globs)).toBe(true);
    expect(isIgnored("x/vendor/matomo/device-detector/README.md", globs)).toBe(true);
    expect(isIgnored("deep/__pycache__/mod.md", globs)).toBe(true);
  });

  it("ignora per suffisso *.dist-info anche con versione nel nome", () => {
    expect(isIgnored("venvproj/site-packages/httpcore-1.0.9.dist-info/licenses/LICENSE.md", globs)).toBe(true);
    expect(isIgnored("libs/foo.egg-info/PKG.md", globs)).toBe(true);
  });

  it("ignora la cartella di primo livello (compat col comportamento storico)", () => {
    // `.obsidian/` non sta più qui: la esclude il plugin leggendo `vault.configDir`.
    expect(isIgnored(".trash/old.md", globs)).toBe(true);
    expect(isIgnored("Templates/nota.md", globs)).toBe(true);
  });

  it("NON ignora una nota reale con nome simile ma non esatto", () => {
    // segmento 'my-venv-notes.md' non è uguale a 'venv' → deve passare
    expect(isIgnored("note/my-venv-notes.md", globs)).toBe(false);
    expect(isIgnored("note/vendored-decisions.md", globs)).toBe(false);
    expect(isIgnored("progetti/wapower/architettura.md", globs)).toBe(false);
    expect(isIgnored("idee/2026/piano.md", globs)).toBe(false);
  });

  it("è case-insensitive sul token e sul path", () => {
    expect(isIgnored("A/B/VENV/lib/x.md", globs)).toBe(true);
    expect(isIgnored("x/Node_Modules/y.md", parseIgnore("node_modules/"))).toBe(true);
  });

  it("token con slash = prefisso multi-segmento", () => {
    const g = parseIgnore("Archivio/vecchio/");
    expect(isIgnored("Archivio/vecchio/nota.md", g)).toBe(true);
    expect(isIgnored("Archivio/nuovo/nota.md", g)).toBe(false);
  });

  it("lista vuota → non ignora nulla", () => {
    expect(isIgnored("qualsiasi/path.md", [])).toBe(false);
  });
});

describe("isDenied (denylist del server, da /init)", () => {
  const patterns = ["fidespay/", "clienti/acme/", "**/CREDENTIALS*.md", "**/allegati/"];

  it.each([
    "fidespay/segreto.md",
    "fidespay/sub/segreto.md",
    "clienti/acme/segreto.md",          // cartella ANNIDATA
    "clienti/acme/2024/segreto.md",
    "CREDENTIALS.md",
    "aicourse/n8n/CREDENTIALS-COMPLETE.md",
    "a/b/allegati/x.md",                // cartella a qualunque profondità
    "./fidespay/segreto.md",            // path canonicalizzato come fa il server
  ])("blocca %s", (path) => {
    expect(isDenied(path, patterns)).toBe(true);
  });

  it.each([
    "progetti/altra.md",
    "fidespay.md",                      // il file omonimo non è la cartella
    "altro/fidespay-old/nota.md",       // match per segmento, non per prefisso
    "clienti/beta/nota.md",
    "aicourse/credentials.md",          // case-sensitive come il server
  ])("lascia passare %s", (path) => {
    expect(isDenied(path, patterns)).toBe(false);
  });

  it("senza regole non blocca nulla (server vecchio: campo assente)", () => {
    expect(isDenied("qualsiasi/nota.md", [])).toBe(false);
  });
});
