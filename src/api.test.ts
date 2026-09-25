import { describe, it, expect, beforeEach } from "vitest";
import { richieste, impostaRisposta, azzeraDoppio } from "../test/doppi/obsidian";
import { CloudBrainAPI, ErroreDocumento } from "./api";

beforeEach(() => azzeraDoppio());

describe("init con capacità", () => {
  it("dichiara le capacità nel corpo", async () => {
    impostaRisposta(() => ({ status: 200, json: { known: [] } }));
    await new CloudBrainAPI("https://x", "k").init(["documenti-per-cartella"]);
    expect(JSON.parse(richieste[0].body!)).toEqual({ capacita: ["documenti-per-cartella"] });
  });
  it("senza argomento il corpo resta {} come prima", async () => {
    impostaRisposta(() => ({ status: 200, json: { known: [] } }));
    await new CloudBrainAPI("https://x", "k").init();
    expect(JSON.parse(richieste[0].body!)).toEqual({});
  });
});

describe("upsertDocument", () => {
  it("POST multipart a /documents con path, ambito e byte, e la chiave", async () => {
    impostaRisposta(() => ({ status: 200, json: { path: "A/a.pdf", status: "queued" } }));
    const dati = new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer;
    const r = await new CloudBrainAPI("https://x", "k").upsertDocument("A/a.pdf", dati);
    expect(r.status).toBe("queued");
    const req = richieste[0];
    expect(req.url).toBe("https://x/api/vault/ingest/documents");
    expect(req.method).toBe("POST");
    expect(req.headers!.Authorization).toBe("Bearer k");
    expect(req.headers!["Content-Type"]).toMatch(/^multipart\/form-data; boundary=/);
    expect(req.body).toContain('name="path"\r\n\r\nA/a.pdf');
    expect(req.body).toContain('name="ambito"\r\n\r\ncartelle-scelte');
    expect(req.body).toContain('filename="a.pdf"');
    expect(req.body).toContain("%PDF");
  });
  it.each([401, 402, 403])("🔴 HTTP %i ferma il sync", async (codice) => {
    impostaRisposta(() => ({ status: codice, json: {} }));
    const e = await new CloudBrainAPI("https://x", "k")
      .upsertDocument("A/a.pdf", new ArrayBuffer(1)).catch((x) => x);
    expect(e).toBeInstanceOf(ErroreDocumento);
    expect(e.ferma).toBe(true);
  });
  it.each([413, 500, 503])("HTTP %i è un fallimento da riprovare, non uno stop", async (codice) => {
    impostaRisposta(() => ({ status: codice, json: {} }));
    const e = await new CloudBrainAPI("https://x", "k")
      .upsertDocument("A/a.pdf", new ArrayBuffer(1)).catch((x) => x);
    expect(e).toBeInstanceOf(ErroreDocumento);
    expect(e.ferma).toBe(false);
    expect(e.status).toBe(codice);
  });
});
