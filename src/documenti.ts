// Regole pure dei documenti del vault (PDF, immagini, Office): NESSUNA dipendenza da
// Obsidian, quindi testabili con Vitest. Il protocollo è quello del client desktop
// CloudBrain: il server accetta documenti solo da chi
// dichiara in `/init` di rispettare le cartelle scelte dall'utente.

/** Capacità dichiarata in `/init`: senza, il server non manda i campi dei documenti. */
export const CAPACITA_DOCUMENTI = "documenti-per-cartella";
/** Campo `ambito` di `POST /documents`: senza, il server risponde `paused` e non legge nulla. */
export const AMBITO_DOCUMENTI = "cartelle-scelte";
/** Esiti che con gli stessi byte non cambieranno: non si rispedisce a ogni giro. */
export const ESITI_DEFINITIVI: ReadonlySet<string> = new Set(["secret", "unsupported", "mismatch"]);
/** Percorsi per richiesta di `/delete`. */
export const MAX_PATH_PER_CANCELLAZIONE = 50;

export interface DocumentoNoto { path: string; hash: string; }

/** Una cartella come la scrive l'utente → come la confrontiamo: senza spazi né slash ai bordi. */
export function normalizzaCartella(cartella: string): string {
  return cartella.trim().replace(/^\/+|\/+$/g, "");
}

/**
 * True se `path` sta nella cartella o nel suo sottoalbero, per almeno una delle cartelle.
 * Per SEGMENTO: «Allegati» non contiene «Allegati-vecchi/». Elenco vuoto = falso: è la
 * regola opt-in, e una cartella vuota nell'elenco NON diventa «tutto il vault».
 */
export function dentroLeCartelle(path: string, cartelle: readonly string[]): boolean {
  for (const grezza of cartelle) {
    const c = normalizzaCartella(grezza);
    if (!c) continue;
    if (path === c || path.startsWith(c + "/")) return true;
  }
  return false;
}

/** Documento = estensione dichiarata dal server (`/init.document_formats`), mai `.md`
 *  (le note hanno la loro strada), mai il lucchetto `~$Nome.docx` di Word ed Excel. */
export function èDocumento(path: string, formati: readonly string[] | null): boolean {
  if (!formati) return false;
  const nome = (path.split("/").pop() || "").toLowerCase();
  if (nome.startsWith("~$")) return false;
  return formati.some((e) => {
    const est = e.toLowerCase();
    return est !== ".md" && nome.endsWith(est);
  });
}

/** Il server cancella un documento attraverso la SUA nota. */
export function notaDelDocumento(path: string): string {
  return `${path}.md`;
}

export async function sha256DeiByte(dati: ArrayBuffer): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", dati);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * I documenti noti al server da cancellare: spariti dal disco, DENTRO le cartelle scelte,
 * non esclusi (preferenze locali o denylist). Togliere una cartella dalla scelta non è
 * cancellare: i suoi documenti restano sul server.
 */
export function daCancellare(
  noti: readonly DocumentoNoto[],
  presenti: ReadonlySet<string>,
  cartelle: readonly string[],
  escluso: (path: string) => boolean,
): string[] {
  return noti.map((d) => d.path)
    .filter((p) => dentroLeCartelle(p, cartelle) && !presenti.has(p) && !escluso(p));
}
