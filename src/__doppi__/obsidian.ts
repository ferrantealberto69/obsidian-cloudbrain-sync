/**
 * Il doppio di prova del modulo `obsidian`.
 *
 * ⚠️ Perché esiste un file invece di un `vi.mock`: il pacchetto `obsidian` su npm è di SOLI
 * TIPI — non ha un entry point eseguibile. Vite non riesce nemmeno a risolverlo, quindi
 * fallisce prima di arrivare al mock («Failed to resolve entry for package "obsidian"»).
 * L'unica via è sostituire il modulo alla radice, con l'alias in `vitest.config.ts`.
 *
 * Dentro Obsidian vero questo file non entra mai: `esbuild.config.mjs` marca `obsidian`
 * come esterno e il plugin usa l'implementazione dell'applicazione ospite.
 *
 * Qui c'è solo ciò che il codice del plugin tocca davvero. Il confine finto è `requestUrl`,
 * cioè la porta HTTP: è lì che si misura se una nota è davvero uscita dal computer.
 */

export interface RichiestaRegistrata {
  url: string;
  method?: string;
  /** Stringa per le chiamate JSON; per i documenti il corpo binario è decodificato in
   *  latin1, così i test possono cercare sia i campi sia i byte. */
  body?: string;
  headers?: Record<string, string>;
  /** Il corpo binario originale, quando c'è. */
  binario?: ArrayBuffer;
}

/** Tutte le richieste HTTP tentate dal plugin, in ordine. */
export const richieste: RichiestaRegistrata[] = [];

type Risponditore = (req: RichiestaRegistrata) => { status: number; json: unknown };

let risponditore: Risponditore = () => ({ status: 200, json: {} });

/** Decide come risponde il server finto. Sollevare qui simula la rete assente. */
export function impostaRisposta(f: Risponditore): void {
  risponditore = f;
}

/** Riporta il doppio allo stato iniziale fra un test e l'altro. */
export function azzeraDoppio(): void {
  richieste.length = 0;
  avvisi.length = 0;
  risponditore = () => ({ status: 200, json: {} });
}

export async function requestUrl(req: {
  url: string; method?: string; body?: string | ArrayBuffer;
  headers?: Record<string, string>; contentType?: string; throw?: boolean;
}) {
  const binario = req.body instanceof ArrayBuffer ? req.body : undefined;
  const body = binario ? new TextDecoder("latin1").decode(binario) : (req.body as string | undefined);
  const registrata: RichiestaRegistrata = {
    url: req.url, method: req.method, body,
    headers: { ...(req.headers || {}), ...(req.contentType ? { "Content-Type": req.contentType } : {}) },
    binario,
  };
  richieste.push(registrata);
  return risponditore(registrata);
}

export class Plugin {
  constructor(public app: any) {}
  addSettingTab(_tab: unknown): void {}
  addCommand(_comando: unknown): void {}
  registerEvent(_riferimento: unknown): void {}
  async loadData(): Promise<any> {
    return null;
  }
  async saveData(_dati: unknown): Promise<void> {}
}

export class PluginSettingTab {
  containerEl: any = { empty() {}, createEl() { return {}; } };
  constructor(public app: unknown, _plugin: unknown) {}
}

export class Setting {
  constructor(_contenitore: unknown) {}
  setName(_n: string): this {
    return this;
  }
  setHeading(): this {
    return this;
  }
  setDesc(_d: string): this {
    return this;
  }
  addText(_f: unknown): this {
    return this;
  }
  addToggle(_f: unknown): this {
    return this;
  }
  addButton(_f: unknown): this {
    return this;
  }
}

export class TFile {
  path = "";
  extension = "md";
}

/** Tutti gli avvisi mostrati a schermo, in ordine — per i test che misurano il TESTO,
 *  non solo che la chiamata non sollevi. Azzerato da `azzeraDoppio`. */
export const avvisi: string[] = [];

/** L'avviso a schermo. */
export class Notice {
  constructor(public messaggio: string) { avvisi.push(messaggio); }
}

export type App = any;

/** `Platform.isMobile` si cambia dai test: è lo stesso oggetto che legge il plugin. */
export const Platform = { isMobile: false };

export class TFolder {
  path = "";
  children: unknown[] = [];
}

export class Menu {
  voci: Array<{ titolo: string; azione: () => unknown }> = [];
  addItem(f: (voce: any) => unknown): this {
    const voce: any = { titolo: "", azione: () => undefined };
    voce.setTitle = (t: string) => { voce.titolo = t; return voce; };
    voce.setIcon = () => voce;
    voce.onClick = (a: () => unknown) => { voce.azione = a; return voce; };
    f(voce);
    this.voci.push(voce);
    return this;
  }
}

export class TAbstractFile {
  path = "";
}

export class FuzzySuggestModal<T> {
  constructor(public app: any) {}
  setPlaceholder(_t: string): void {}
  open(): void {}
  getItems(): T[] { return []; }
  getItemText(_x: T): string { return ""; }
  onChooseItem(_x: T, _e: unknown): void {}
}
