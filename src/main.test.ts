import { describe, it, expect, beforeEach } from "vitest";
import { TFile } from "obsidian";
// I comandi del doppio si importano per percorso, non da "obsidian": i tipi veri del
// pacchetto non li conoscono e `tsc` avrebbe ragione a lamentarsi. È comunque lo STESSO
// modulo — l'alias di `vitest.config.ts` risolve "obsidian" proprio a questo file.
import { richieste, impostaRisposta, azzeraDoppio, type RichiestaRegistrata } from "../test/doppi/obsidian";
import CloudBrainSync from "./main";

/**
 * La denylist attraverso un riavvio di Obsidian.
 *
 * 🔴 Il difetto che questi test misurano: `this.denylist` viveva SOLO in memoria e veniva
 * riempita SOLO dentro `fullSync()`. Chi chiude Obsidian e lo riapre riparte con la lista
 * vuota — e da quel momento gli eventi incrementali (`create`/`modify`/`rename`) spingono al
 * server anche le note che il vault esclude di proposito. Non serve un errore: basta salvare
 * un file. La denylist è un controllo di riservatezza, quindi deve fallire CHIUSA: se non si
 * sa, non si manda.
 *
 * Il confine finto è `requestUrl`, la porta HTTP vera del plugin. Misurare lì, e non sui
 * metodi di `CloudBrainAPI`, è ciò che rende questi test capaci di vedere se una nota è
 * davvero uscita dal computer.
 */

/** Un file markdown che supera `instanceof TFile`. */
function nota(percorso: string): TFile {
  const f = new TFile();
  f.path = percorso;
  f.extension = "md";
  return f;
}

/** L'`App` minima che `onload` tocca davvero, con i gestori degli eventi catturati. */
function creaApp(contenuti: Record<string, string>) {
  const gestori: Record<string, (...a: any[]) => any> = {};
  return {
    gestori,
    workspace: { onLayoutReady: (cb: () => void) => cb(), on: () => ({}) },
    vault: {
      on: (nome: string, cb: (...a: any[]) => any) => {
        gestori[nome] = cb;
        return {};
      },
      getMarkdownFiles: () => Object.keys(contenuti).map(nota),
      getFiles: () => Object.keys(contenuti).map(nota),
      read: async (f: TFile) => contenuti[f.path] ?? "",
      readBinary: async (f: TFile) => new TextEncoder().encode(contenuti[f.path] ?? "").buffer,
      getAbstractFileByPath: (p: string) => nota(p),
    },
  };
}

/** Avvia il plugin con impostazioni già su disco: è la situazione dopo un riavvio. */
async function avvia(salvate: Record<string, unknown>, contenuti: Record<string, string> = {}) {
  const app = creaApp(contenuti);
  const plugin = new (CloudBrainSync as any)(app) as CloudBrainSync;
  const salvataggi: any[] = [];
  (plugin as any).loadData = async () => salvate;
  (plugin as any).saveData = async (dati: any) => {
    // Copia profonda: `settings` è lo stesso oggetto a ogni salvataggio, quindi tenerne il
    // riferimento mostrerebbe solo l'ultimo stato e non ciò che è finito su disco *allora*.
    salvataggi.push(JSON.parse(JSON.stringify(dati)));
  };
  await plugin.onload();
  return { app, plugin, salvataggi };
}

const inviate = () => richieste.filter((r: RichiestaRegistrata) => r.url.endsWith("/notes"));
const cancellate = () => richieste.filter((r: RichiestaRegistrata) => r.url.endsWith("/delete"));

beforeEach(() => {
  azzeraDoppio();
  impostaRisposta((req: RichiestaRegistrata) =>
    req.url.endsWith("/init")
      ? { status: 200, json: { known: [], denylist: ["segreti/"] } }
      : { status: 200, json: {} },
  );
});

describe("la denylist sopravvive al riavvio", () => {
  it("🔴 all'avvio la denylist si carica: un file escluso NON parte senza aver mai fatto un full sync", async () => {
    // È la giornata normale di un utente: apre Obsidian, tocca una nota, non lancia nessun
    // sync manuale. Prima della correzione qui partiva un POST /notes con dentro il
    // contenuto di una nota che il vault aveva escluso.
    const { app } = await avvia(
      { apiKey: "chiave", endpoint: "https://cloudbrain.it" },
      { "segreti/chiave-api.md": "sk_live_qualcosa" },
    );

    await app.gestori.create(nota("segreti/chiave-api.md"));

    expect(inviate()).toEqual([]);
  });

  it("una nota fuori dalla denylist parte comunque: la correzione non spegne il sync", async () => {
    const { app } = await avvia(
      { apiKey: "chiave", endpoint: "https://cloudbrain.it" },
      { "diario/lunedi.md": "oggi" },
    );

    await app.gestori.create(nota("diario/lunedi.md"));

    expect(inviate()).toHaveLength(1);
    expect(inviate()[0].body).toContain("diario/lunedi.md");
  });

  it("🔴 se il server non risponde all'avvio vale l'ultima denylist conosciuta: si fallisce CHIUSI", async () => {
    // Il caso che una semplice chiamata a `/init` dentro `onload` NON copre: senza rete la
    // lista resterebbe vuota e il buco si riaprirebbe identico. Per questo la denylist è
    // persistita insieme alle altre impostazioni.
    impostaRisposta(() => {
      throw new Error("rete assente");
    });

    const { app } = await avvia(
      { apiKey: "chiave", endpoint: "https://cloudbrain.it", denylist: ["segreti/"] },
      { "segreti/chiave-api.md": "sk_live_qualcosa" },
    );

    await app.gestori.create(nota("segreti/chiave-api.md"));

    expect(inviate()).toEqual([]);
  });

  it("la denylist aggiornata dal server sostituisce quella su disco", async () => {
    // La dashboard è la fonte di verità: se una regola viene tolta, il plugin si riallinea al
    // primo avvio utile invece di restare fedele a una copia vecchia.
    impostaRisposta((req: RichiestaRegistrata) =>
      req.url.endsWith("/init")
        ? { status: 200, json: { known: [], denylist: ["bozze/"] } }
        : { status: 200, json: {} },
    );

    const { app } = await avvia(
      { apiKey: "chiave", endpoint: "https://cloudbrain.it", denylist: ["segreti/"] },
      { "segreti/vecchia.md": "regola tolta", "bozze/appunto.md": "regola nuova" },
    );

    await app.gestori.create(nota("bozze/appunto.md"));
    await app.gestori.create(nota("segreti/vecchia.md"));

    expect(inviate()).toHaveLength(1);
    expect(inviate()[0].body).toContain("segreti/vecchia.md");
  });

  it("🔴 la denylist finisce DAVVERO su disco all'avvio, non solo in memoria", async () => {
    // Il test che mancava: senza di questo, togliere il `saveSettings()` dentro
    // `aggiornaDenylist` lasciava la suite tutta verde — e il difetto tornava intero al primo
    // avvio senza rete, perché su disco non c'era mai stato niente da rileggere.
    const { salvataggi } = await avvia({ apiKey: "chiave", endpoint: "https://cloudbrain.it" });

    expect(salvataggi.length).toBeGreaterThan(0);
    expect(salvataggi[salvataggi.length - 1].denylist).toEqual(["segreti/"]);
  });

  it("senza chiave API l'avvio non chiama il server: niente 401 a ogni apertura di Obsidian", async () => {
    await avvia({ apiKey: "", endpoint: "https://cloudbrain.it" });

    expect(richieste).toEqual([]);
  });

  it("anche la cancellazione rispetta la denylist caricata all'avvio", async () => {
    // `onDelete` passa dallo stesso filtro: senza denylist mandava al server il percorso di
    // una nota esclusa, che è già di per sé un'informazione che non doveva uscire.
    const { app } = await avvia({ apiKey: "chiave", endpoint: "https://cloudbrain.it" });

    await app.gestori.delete(nota("segreti/chiave-api.md"));

    expect(cancellate()).toEqual([]);
  });
});
