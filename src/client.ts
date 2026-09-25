// Helper puri del client CloudBrain: hashing byte-identico al server (sha256 su
// UTF-8), calcolo del delta, batching, matching dei path ignorati. NESSUNA dipendenza
// da Obsidian → testabili con Vitest. Le chiamate HTTP stanno in api.ts (usano
// requestUrl di Obsidian).

export interface KnownNote { path: string; hash: string; }
export interface Delta { upsert: string[]; delete: string[]; }

// --- denylist pubblicata dal server in /init ---------------------------------
// Diversa da `isIgnored`: quella è la preferenza LOCALE dell'utente (rumore da non
// sincronizzare), questa è la regola del VAULT decisa dalla dashboard. Il server la
// applica comunque (risponde `blocked`), ma senza il filtro qui i byte esclusi
// partono lo stesso a ogni sync: una nota bloccata non entra in cb_files, quindi non
// torna mai da /init e rientra nel delta all'infinito.
// Semantica allineata a backend/app/services/ingest/denylist.py: match per SEGMENTO,
// `**` = zero o più segmenti, CASE-SENSITIVE (a differenza di isIgnored), path
// canonicalizzato (`.`, `..`, slash doppi).

function segments(value: string): string[] {
  const out: string[] = [];
  for (const seg of value.trim().split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { out.pop(); continue; }
    out.push(seg);
  }
  return out;
}

/** Glob di UN segmento: `*` e `?` non attraversano i separatori, il resto è letterale.
 *  Un metacarattere non supportato resta letterale → al più il client blocca di meno
 *  del server, mai di più: il server resta l'autorità e risponde comunque `blocked`. */
function segMatch(seg: string, pattern: string): boolean {
  const rx = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${rx}$`).test(seg);
}

function seqMatch(pat: string[], target: string[]): boolean {
  if (pat.length === 0) return target.length === 0;
  const [head, ...rest] = pat;
  if (head === "**") {
    for (let i = 0; i <= target.length; i++) if (seqMatch(rest, target.slice(i))) return true;
    return false;
  }
  if (target.length === 0) return false;
  if (!segMatch(target[0], head)) return false;
  return seqMatch(rest, target.slice(1));
}

/** True se `path` è coperto da almeno un pattern della denylist del server. */
export function isDenied(path: string, patterns: string[]): boolean {
  const target = segments(path);
  if (target.length === 0) return false;
  for (const raw of patterns || []) {
    const pat = (raw || "").trim();
    const parts = segments(pat);
    if (parts.length === 0) continue;
    if (pat.endsWith("/")) {
      // cartella: copre tutto il sottoalbero, quindi un prefisso PROPRIO del path
      for (let k = 1; k < target.length; k++) if (seqMatch(parts, target.slice(0, k))) return true;
    } else if (seqMatch(parts, target)) {
      return true;
    }
  }
  return false;
}

export async function sha256Hex(content: string): Promise<string> {
  const data = new TextEncoder().encode(content);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** local: mappa path→hash locale. known: hash noti al server (da /init). */
export function computeDelta(local: Record<string, string>, known: KnownNote[]): Delta {
  const knownMap = new Map(known.map((k) => [k.path, k.hash]));
  const upsert: string[] = [];
  for (const [path, hash] of Object.entries(local)) {
    if (knownMap.get(path) !== hash) upsert.push(path); // nuovo o cambiato
  }
  const localSet = new Set(Object.keys(local));
  const del = known.map((k) => k.path).filter((p) => !localSet.has(p));
  return { upsert, delete: del };
}

/** Batcher: spezza gli upsert in gruppi da `size` (default 40, range consigliato 25–50). */
export function chunk<T>(arr: T[], size = 40): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// Cartelle/pattern di rumore ignorati di default. Coprono i vault che contengono
// interi progetti di codice (venv, dipendenze, backup) oltre alle cartelle Obsidian.
// Il match è per SEGMENTO del path (vedi isIgnored), quindi cattura anche le cartelle
// ANNIDATE — es. `progetti/wapower/venv/lib/site-packages/x/README.md`.
export const DEFAULT_IGNORE =
  ".trash/, Templates/, node_modules/, venv/, .venv/, " +
  "site-packages/, vendor/, __pycache__/, .git/, backup/, backups/, " +
  "*.dist-info, *.egg-info";

/** Normalizza la stringa "Ignora" (glob separati da virgola) in una lista di token. */
export function parseIgnore(raw: string): string[] {
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * True se `path` va ignorato dato l'elenco di glob `globs`. Case-insensitive.
 * Regole per ogni token (trimmato, senza slash finali):
 *   - "*.suffix"  → match se un SEGMENTO del path termina con ".suffix"
 *                   (es. `*.dist-info` cattura `httpcore-1.0.9.dist-info/`).
 *   - "a/b" (con /) → match come prefisso di cartella (`path === a/b` o inizia con `a/b/`).
 *   - "name"      → match se un QUALSIASI segmento del path è esattamente `name`
 *                   (cattura sia la cartella di primo livello sia quelle annidate).
 * Il match per segmento è la differenza chiave rispetto al vecchio `startsWith`:
 * prima `venv/` ignorava solo i path che INIZIAVANO con `venv/`; ora ignora `venv`
 * ovunque compaia nell'albero.
 */
export function isIgnored(path: string, globs: string[]): boolean {
  const pl = path.toLowerCase();
  const segs = pl.split("/").filter(Boolean);
  for (const raw of globs) {
    const g = raw.trim().replace(/\/+$/, "").toLowerCase();
    if (!g) continue;
    if (g.startsWith("*.")) {
      const suffix = g.slice(1); // ".dist-info"
      if (segs.some((s) => s.endsWith(suffix))) return true;
    } else if (g.includes("/")) {
      if (pl === g || pl.startsWith(g + "/")) return true; // prefisso multi-segmento
    } else {
      if (segs.includes(g)) return true; // segmento esatto (root o annidato)
    }
  }
  return false;
}
