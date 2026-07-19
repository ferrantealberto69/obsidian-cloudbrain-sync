// Helper puri del client CloudBrain: hashing byte-identico al server (sha256 su
// UTF-8), calcolo del delta, batching. NESSUNA dipendenza da Obsidian → testabili
// con Vitest. Le chiamate HTTP stanno in api.ts (usano requestUrl di Obsidian).

export interface KnownNote { path: string; hash: string; }
export interface Delta { upsert: string[]; delete: string[]; }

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
