import { describe, it, expect } from "vitest";
import { corpoMultipart } from "./multipart";

const testo = (b: ArrayBuffer) => new TextDecoder().decode(b);

describe("corpoMultipart", () => {
  it("campi di testo, poi il file, con il confine dichiarato nel content-type", () => {
    const dati = new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer; // %PDF
    const { body, contentType } = corpoMultipart(
      { path: "Allegati/a.pdf", ambito: "cartelle-scelte" },
      { campo: "file", nome: "a.pdf", dati },
      "XYZ",
    );
    expect(contentType).toBe("multipart/form-data; boundary=XYZ");
    expect(testo(body)).toBe(
      "--XYZ\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\nAllegati/a.pdf\r\n" +
      "--XYZ\r\nContent-Disposition: form-data; name=\"ambito\"\r\n\r\ncartelle-scelte\r\n" +
      "--XYZ\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.pdf\"\r\n" +
      "Content-Type: application/octet-stream\r\n\r\n%PDF\r\n--XYZ--\r\n",
    );
  });

  it("🔴 i byte del file arrivano intatti, anche quelli che non sono UTF-8", () => {
    const grezzi = new Uint8Array([0x00, 0xff, 0x0d, 0x0a, 0x80]);
    const { body } = corpoMultipart({}, { campo: "file", nome: "x.bin", dati: grezzi.buffer }, "B");
    const tutto = new Uint8Array(body);
    const intestazione = new TextEncoder().encode(
      "--B\r\nContent-Disposition: form-data; name=\"file\"; filename=\"x.bin\"\r\n" +
      "Content-Type: application/octet-stream\r\n\r\n").length;
    expect(Array.from(tutto.slice(intestazione, intestazione + 5))).toEqual([0x00, 0xff, 0x0d, 0x0a, 0x80]);
  });

  it("🔴 un nome con virgolette o a capo non spezza le intestazioni", () => {
    const { body } = corpoMultipart({}, { campo: "file", nome: "a\"b\r\nX: y.pdf", dati: new ArrayBuffer(0) }, "B");
    expect(testo(body)).toContain("filename=\"a_b__X: y.pdf\"");
  });

  it("senza confine esplicito ne genera uno che non compare nel nome", () => {
    const { contentType } = corpoMultipart({}, { campo: "file", nome: "a.pdf", dati: new ArrayBuffer(0) });
    expect(contentType).toMatch(/^multipart\/form-data; boundary=----CloudBrain[0-9a-f]{16}$/);
  });
});
