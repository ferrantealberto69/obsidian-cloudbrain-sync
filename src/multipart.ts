// Corpo `multipart/form-data` costruito a mano. `requestUrl` di Obsidian (l'unica porta
// HTTP che funziona anche su mobile e senza CORS) accetta `string | ArrayBuffer`, non un
// `FormData`: per spedire un PDF a `POST /documents` serve il corpo già in byte.

export interface FileDaSpedire { campo: string; nome: string; dati: ArrayBuffer; }

/** Virgolette, backslash e a capo nel nome chiuderebbero l'intestazione: diventano `_`. */
function nomeSicuro(nome: string): string {
  return nome.replace(/["\\\r\n]/g, "_");
}

function confineCasuale(): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return "----CloudBrain" + Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function corpoMultipart(
  campi: Record<string, string>,
  file: FileDaSpedire,
  confine: string = confineCasuale(),
): { body: ArrayBuffer; contentType: string } {
  const enc = new TextEncoder();
  let testa = "";
  for (const [nome, valore] of Object.entries(campi)) {
    testa += `--${confine}\r\nContent-Disposition: form-data; name="${nome}"\r\n\r\n${valore}\r\n`;
  }
  testa += `--${confine}\r\nContent-Disposition: form-data; name="${file.campo}"; ` +
    `filename="${nomeSicuro(file.nome)}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const inizio = enc.encode(testa);
  const fine = enc.encode(`\r\n--${confine}--\r\n`);
  const dati = new Uint8Array(file.dati);
  const out = new Uint8Array(inizio.length + dati.length + fine.length);
  out.set(inizio, 0);
  out.set(dati, inizio.length);
  out.set(fine, inizio.length + dati.length);
  return { body: out.buffer, contentType: `multipart/form-data; boundary=${confine}` };
}
