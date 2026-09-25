import { describe, it, expect } from "vitest";
import {
  dentroLeCartelle, èDocumento, notaDelDocumento, sha256DeiByte, daCancellare,
  normalizzaCartella, CAPACITA_DOCUMENTI, AMBITO_DOCUMENTI, ESITI_DEFINITIVI,
} from "./documenti";

const FORMATI = [".pdf", ".png", ".docx", ".md"];

describe("costanti di protocollo", () => {
  it("coincidono con quelle del server (vault_ingest/routes.py)", () => {
    expect(CAPACITA_DOCUMENTI).toBe("documenti-per-cartella");
    expect(AMBITO_DOCUMENTI).toBe("cartelle-scelte");
    expect([...ESITI_DEFINITIVI].sort()).toEqual(["mismatch", "secret", "unsupported"]);
  });
});

describe("normalizzaCartella", () => {
  it("toglie spazi e slash ai bordi, tiene quelli interni", () => {
    expect(normalizzaCartella(" /Allegati/Fatture/ ")).toBe("Allegati/Fatture");
    expect(normalizzaCartella("/")).toBe("");
  });
});

describe("dentroLeCartelle", () => {
  it("vale per la cartella e il suo sottoalbero", () => {
    expect(dentroLeCartelle("Allegati/a.pdf", ["Allegati"])).toBe(true);
    expect(dentroLeCartelle("Allegati/2026/a.pdf", ["Allegati"])).toBe(true);
  });
  it("🔴 un prefisso di NOME non basta: «Allegati-vecchi» non è dentro «Allegati»", () => {
    expect(dentroLeCartelle("Allegati-vecchi/a.pdf", ["Allegati"])).toBe(false);
  });
  it("🔴 nessuna cartella scelta = niente è dentro (opt-in)", () => {
    expect(dentroLeCartelle("Allegati/a.pdf", [])).toBe(false);
  });
  it("una cartella vuota o «/» nell'elenco NON vuol dire «tutto il vault»", () => {
    expect(dentroLeCartelle("segreti/a.pdf", ["", "/"])).toBe(false);
  });
  it("è case-sensitive come i percorsi del vault", () => {
    expect(dentroLeCartelle("allegati/a.pdf", ["Allegati"])).toBe(false);
  });
});

describe("èDocumento", () => {
  it("riconosce le estensioni dichiarate dal server, senza badare alle maiuscole", () => {
    expect(èDocumento("a/Scan.PDF", FORMATI)).toBe(true);
    expect(èDocumento("a/foto.png", FORMATI)).toBe(true);
  });
  it("🔴 una nota .md non è mai un documento (diventerebbe x.md.md)", () => {
    expect(èDocumento("a/nota.md", FORMATI)).toBe(false);
  });
  it("scarta i lucchetti di Office «~$…»", () => {
    expect(èDocumento("a/~$Contratto.docx", FORMATI)).toBe(false);
  });
  it("🔴 senza formati dal server (null) niente è un documento", () => {
    expect(èDocumento("a/scan.pdf", null)).toBe(false);
  });
  it("un'estensione non dichiarata resta fuori", () => {
    expect(èDocumento("a/archivio.zip", FORMATI)).toBe(false);
  });
});

describe("notaDelDocumento", () => {
  it("è il percorso con .md in coda, come sul server", () => {
    expect(notaDelDocumento("Allegati/a.pdf")).toBe("Allegati/a.pdf.md");
  });
});

describe("sha256DeiByte", () => {
  it("hash dei byte, uguale a hashlib.sha256 del server", async () => {
    const dati = new TextEncoder().encode("abc").buffer;
    expect(await sha256DeiByte(dati)).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("daCancellare", () => {
  const noti = [
    { path: "Allegati/sparito.pdf", hash: "h1" },
    { path: "Allegati/presente.pdf", hash: "h2" },
    { path: "Altro/sparito.pdf", hash: "h3" },
    { path: "Allegati/escluso.pdf", hash: "h4" },
  ];
  const presenti = new Set(["Allegati/presente.pdf"]);
  it("solo i noti spariti dal disco, DENTRO le cartelle scelte, non esclusi", () => {
    expect(daCancellare(noti, presenti, ["Allegati"], (p) => p.endsWith("escluso.pdf")))
      .toEqual(["Allegati/sparito.pdf"]);
  });
  it("🔴 togliere una cartella dalla scelta non cancella i suoi documenti", () => {
    expect(daCancellare(noti, presenti, [], () => false)).toEqual([]);
  });
});
