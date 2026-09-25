// Client HTTP verso l'API di ingestione CloudBrain. Usa `requestUrl` di Obsidian
// (non `fetch`): bypassa il CORS del browser Electron e funziona anche su mobile.
import { requestUrl } from "obsidian";
import type { KnownNote } from "./client";
import { corpoMultipart } from "./multipart";
import { AMBITO_DOCUMENTI, type DocumentoNoto } from "./documenti";

/** Errore HTTP di `POST /documents`. `ferma` = chiave, abbonamento o spazio: inutile
 *  proseguire con gli altri file (401/403/402). Il resto si riprova al giro dopo. */
export class ErroreDocumento extends Error {
  constructor(public status: number, public ferma: boolean) {
    super(`CloudBrain /documents: HTTP ${status}`);
  }
}

export interface RispostaInit {
  known: KnownNote[];
  denylist?: string[];
  /** Presenti solo se il client dichiara `documenti-per-cartella` e il server ha
   *  l'interruttore acceso: assenti = nessun documento da spingere. */
  documents?: DocumentoNoto[];
  document_formats?: string[];
  document_max_bytes?: number;
}

export class CloudBrainAPI {
  constructor(private endpoint: string, private apiKey: string) {}

  // `res.json` è tipato `any` da Obsidian (`RequestUrlResponse.json: any`): il cast
  // esplicito a `T` è la frontiera dichiarata, non un `any` che si propaga in silenzio.
  private async call<T>(path: string, method: string, body?: unknown): Promise<T> {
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
    return res.json as T;
  }

  // `denylist` sono i pattern che il vault esclude (decisi dalla dashboard). Un server
  // vecchio non manda il campo: il chiamante deve trattarlo come lista vuota.
  // `capacita`: ciò che il plugin sa fare. Con `documenti-per-cartella` il server risponde
  // anche con i campi dei documenti (vedi `RispostaInit`).
  init(capacita: string[] = []): Promise<RispostaInit> {
    return this.call<RispostaInit>("/init", "POST", capacita.length ? { capacita } : {});
  }

  /** Un documento per richiesta, multipart. Esito per file dentro un 200 (`queued`,
   *  `unchanged`, `blocked`, `secret`…); i codici HTTP diventano `ErroreDocumento`. */
  async upsertDocument(path: string, dati: ArrayBuffer): Promise<{ status: string; detail?: string }> {
    const { body, contentType } = corpoMultipart(
      { path, ambito: AMBITO_DOCUMENTI },
      { campo: "file", nome: path.split("/").pop() || "documento", dati },
    );
    const res = await requestUrl({
      url: `${this.endpoint}/api/vault/ingest/documents`,
      method: "POST",
      contentType,
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body,
      throw: false,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new ErroreDocumento(res.status, [401, 402, 403].includes(res.status));
    }
    return res.json as { status: string; detail?: string };
  }

  upsert(notes: { path: string; content: string; hash: string }[]): Promise<unknown> {
    return this.call<unknown>("/notes", "POST", { notes });
  }

  delete(paths: string[]): Promise<unknown> {
    return this.call<unknown>("/delete", "POST", { paths });
  }

  // `lastSync` è passato da stringa ISO a epoch in MILLISECONDI con la Fase 9: il
  // contratto della Console vuole gli istanti interi. Il plugin non lo ha mai letto
  // (mostra solo `notesIndexed`), ma il tipo dichiarato era comunque una promessa
  // sbagliata. La stringa di prima resta disponibile su `lastSyncIso`.
  status(): Promise<{
    notesIndexed: number;
    notesPending: number;
    lastSync: number | null;
    lastSyncIso: string | null;
  }> {
    return this.call<{
      notesIndexed: number;
      notesPending: number;
      lastSync: number | null;
      lastSyncIso: string | null;
    }>("/status", "GET");
  }
}
