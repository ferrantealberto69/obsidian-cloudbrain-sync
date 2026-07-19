// Client HTTP verso l'API di ingestione CloudBrain. Usa `requestUrl` di Obsidian
// (non `fetch`): bypassa il CORS del browser Electron e funziona anche su mobile.
import { requestUrl } from "obsidian";
import type { KnownNote } from "./client";

export class CloudBrainAPI {
  constructor(private endpoint: string, private apiKey: string) {}

  private async call(path: string, method: string, body?: unknown): Promise<any> {
    const res = await requestUrl({
      url: `${this.endpoint}/api/vault/ingest${path}`,
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      throw: false, // gestiamo noi lo status: requestUrl solleverebbe su non-2xx
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`CloudBrain ${path}: HTTP ${res.status}`);
    }
    return res.json;
  }

  init(): Promise<{ known: KnownNote[] }> {
    return this.call("/init", "POST", {});
  }

  upsert(notes: { path: string; content: string; hash: string }[]) {
    return this.call("/notes", "POST", { notes });
  }

  delete(paths: string[]) {
    return this.call("/delete", "POST", { paths });
  }

  status(): Promise<{ notesIndexed: number; lastSync: string | null }> {
    return this.call("/status", "GET");
  }
}
