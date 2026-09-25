import { describe, it, expect, beforeEach, vi } from "vitest";
import { TFile, TFolder, Platform, Menu } from "obsidian";
import { richieste, impostaRisposta, azzeraDoppio, avvisi, type RichiestaRegistrata } from "../test/doppi/obsidian";
import CloudBrainSync from "./main";

/**
 * I documenti del vault (PDF, immagini) misurati sulla porta HTTP vera, `requestUrl`.
 * Regola che conta più di tutte (i documenti partono solo per scelta esplicita): un file esce dal
 * computer SOLO se sta in una cartella scelta dall'utente.
 */

function file(percorso: string): TFile {
  const f = new TFile();
  f.path = percorso;
  f.extension = (percorso.split(".").pop() || "").toLowerCase();
  return f;
}

const FORMATI = [".pdf", ".png", ".md"];

/**
 * `esistenti`: le cartelle che `getAbstractFileByPath` deve ancora trovare — di default
 * TUTTE (comportamento storico: ogni path "esiste" per i test che non se ne curano).
 * Quando un test passa un `Set` esplicito, un path FUORI da quel set torna `null`: è come
 * dire «questa cartella non c'è più», il segnale che `onRename` usa per riconoscere che
 * l'evento di un figlio è arrivato PRIMA di quello della cartella (spec item 1c).
 *
 * `contenuti[path] === null`: il file è elencato (compare in `getFiles`) ma illeggibile —
 * `readBinary` solleva, come un file sparito a metà scrittura. Serve al test di item 6 che
 * guarda se un file del genere finisce comunque cancellato dal server.
 */
function creaApp(contenuti: Record<string, string | null>, esistenti?: Set<string>) {
  const gestori: Record<string, (...a: any[]) => any> = {};
  const menu: Record<string, (...a: any[]) => any> = {};
  return {
    gestori, menu,
    workspace: {
      onLayoutReady: (cb: () => void) => cb(),
      on: (nome: string, cb: (...a: any[]) => any) => { menu[nome] = cb; return {}; },
    },
    vault: {
      configDir: ".config-personale",
      on: (nome: string, cb: (...a: any[]) => any) => { gestori[nome] = cb; return {}; },
      getMarkdownFiles: () => Object.keys(contenuti).filter((p) => p.endsWith(".md")).map(file),
      getFiles: () => Object.keys(contenuti).map(file),
      read: async (f: TFile) => contenuti[f.path] ?? "",
      readBinary: async (f: TFile) => {
        if (!(f.path in contenuti) || contenuti[f.path] === null) throw new Error("sparito");
        return new TextEncoder().encode(contenuti[f.path] as string).buffer;
      },
      getAbstractFileByPath: (p: string) => (esistenti && !esistenti.has(p) ? null : file(p)),
    },
  };
}

async function avvia(
  salvate: Record<string, unknown>,
  contenuti: Record<string, string | null>,
  esistenti?: Set<string>,
) {
  const app = creaApp(contenuti, esistenti);
  const plugin = new (CloudBrainSync as any)(app) as any;
  plugin.loadData = async () => salvate;
  const salvataggi: any[] = [];
  plugin.saveData = async (dati: any) => { salvataggi.push(JSON.parse(JSON.stringify(dati))); };
  await plugin.onload();
  return { app, plugin, salvataggi };
}

let rispostaInit: Record<string, unknown>;
let esitoDocumento: (r: RichiestaRegistrata) => { status: number; json: unknown };

beforeEach(() => {
  azzeraDoppio();
  Platform.isMobile = false;
  rispostaInit = { known: [], denylist: [], documents: [], document_formats: FORMATI, document_max_bytes: 1000 };
  esitoDocumento = () => ({ status: 200, json: { status: "queued" } });
  impostaRisposta((req) => {
    if (req.url.endsWith("/init")) return { status: 200, json: rispostaInit };
    if (req.url.endsWith("/documents")) return esitoDocumento(req);
    if (req.url.endsWith("/status")) return { status: 200, json: { notesIndexed: 0 } };
    return { status: 200, json: {} };
  });
});

const documentiInviati = () => richieste.filter((r) => r.url.endsWith("/documents"));
const cancellazioni = () => richieste.filter((r) => r.url.endsWith("/delete"))
  .flatMap((r) => JSON.parse(r.body!).paths as string[]);
const BASE = { apiKey: "k", endpoint: "https://x", documenti: true, cartelleDocumenti: ["Allegati"] };

describe("sync completo: documenti", () => {
  it("spinge i documenti DENTRO le cartelle scelte", async () => {
    const { plugin } = await avvia(BASE, { "Allegati/a.pdf": "%PDF-1", "Allegati/sub/f.png": "PNG" });
    await plugin.fullSync();
    const percorsi = documentiInviati().map((r) => /name="path"\r\n\r\n([^\r]*)/.exec(r.body!)![1]).sort();
    expect(percorsi).toEqual(["Allegati/a.pdf", "Allegati/sub/f.png"]);
  });

  it("🔴 M1: un documento FUORI dalle cartelle scelte non esce dal computer", async () => {
    const { plugin } = await avvia(BASE, { "Privato/passaporto.png": "PNG", "Allegati/a.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati().some((r) => r.body!.includes("passaporto"))).toBe(false);
  });

  it("🔴 M2: /init dichiara la capacità documenti-per-cartella", async () => {
    const { plugin } = await avvia(BASE, {});
    await plugin.fullSync();
    const init = richieste.filter((r) => r.url.endsWith("/init"));
    expect(init.length).toBeGreaterThan(0);
    for (const r of init) expect(JSON.parse(r.body!).capacita).toEqual(["documenti-per-cartella"]);
  });

  it("🔴 M3: con l'interruttore spento non parte nessun documento", async () => {
    const { plugin } = await avvia({ ...BASE, documenti: false }, { "Allegati/a.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
  });

  it("🔴 nessuna cartella scelta = nessun documento, anche con l'interruttore acceso", async () => {
    const { plugin } = await avvia({ ...BASE, cartelleDocumenti: [] }, { "Allegati/a.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
  });

  it("🔴 server senza campi documenti (interruttore spento lassù) = nessun invio", async () => {
    rispostaInit = { known: [], denylist: [] };
    const { plugin } = await avvia(BASE, { "Allegati/a.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
  });

  it("la denylist del vault ferma il documento prima di leggerlo", async () => {
    rispostaInit = { ...rispostaInit, denylist: ["Allegati/riservato/"] };
    const { plugin } = await avvia(BASE, { "Allegati/riservato/c.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
  });

  it("stesso hash del server = non si rispedisce", async () => {
    const { sha256DeiByte } = await import("./documenti");
    const vero = await sha256DeiByte(new TextEncoder().encode("%PDF").buffer);
    rispostaInit = { ...rispostaInit, documents: [{ path: "Allegati/a.pdf", hash: vero }] };
    const { plugin } = await avvia(BASE, { "Allegati/a.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
  });

  it("oltre document_max_bytes non si spedisce", async () => {
    const { plugin } = await avvia(BASE, { "Allegati/grande.pdf": "x".repeat(1001) });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
  });

  it("LOW: un documento oltre il limite NON è un «fallito da riprovare»: l'avviso finale lo conta a parte", async () => {
    // Prima del fix, `esito.falliti++` faceva credere all'utente che rilanciando il sync il
    // documento sarebbe passato — ma sopra il limite non passerà MAI, finché resta così
    // grande. Un conteggio proprio (`troppoGrandi`) evita l'avviso «rilancia il sync»
    // fuorviante e ne dà uno più onesto.
    const { plugin } = await avvia(BASE, { "Allegati/grande.pdf": "x".repeat(1001) });
    await plugin.fullSync();
    const ultimo = avvisi[avvisi.length - 1];
    expect(ultimo).toContain("1 documenti oltre il limite");
    expect(ultimo).not.toContain("rilancia il sync");
  });

  it("esito definitivo (secret) con gli stessi byte non si rispedisce al giro dopo", async () => {
    esitoDocumento = () => ({ status: 200, json: { status: "secret" } });
    const { plugin } = await avvia(BASE, { "Allegati/chiave.txt.pdf": "%PDF" });
    await plugin.fullSync();
    await plugin.fullSync();
    expect(documentiInviati()).toHaveLength(1);
  });

  it("MEDIUM: la denylist sulla NOTA del documento (path + \".md\") ferma il push, non solo quella sul path grezzo", async () => {
    // Il server blocca un documento se è denylistato il path OPPURE `path + ".md"` (la sua
    // nota). Prima del fix il client controllava solo il path grezzo: un PDF così bloccato
    // veniva rispedito a ogni sync, per sempre, senza mai riuscire.
    rispostaInit = { ...rispostaInit, denylist: ["Allegati/x.pdf.md"] };
    const { plugin } = await avvia(BASE, { "Allegati/x.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
  });

  it("cancella dal server solo i documenti spariti DENTRO le cartelle scelte", async () => {
    rispostaInit = {
      ...rispostaInit,
      documents: [{ path: "Allegati/vecchio.pdf", hash: "h" }, { path: "Altro/vecchio.pdf", hash: "h" }],
    };
    const { plugin } = await avvia(
      { ...BASE, statoDocumenti: { "Allegati/vecchio.pdf": "h", "Altro/vecchio.pdf": "h" } },
      {},
    );
    await plugin.fullSync();
    expect(cancellazioni()).toEqual(["Allegati/vecchio.pdf.md"]);
  });

  it("MEDIUM: un dispositivo SECONDARIO non cancella un documento che non ha mai avuto lui stesso", async () => {
    // Il telefono con la sync degli allegati spenta: `/init.documents` elenca i documenti
    // spinti da QUALSIASI dispositivo, ma questo qui non li ha mai avuti sul disco né in
    // `statoDocumenti`. Senza il fix, "sparito dal disco" bastava per cancellarlo dal
    // server — anche se non ci è mai stato, su questo dispositivo.
    rispostaInit = { ...rispostaInit, documents: [{ path: "Allegati/altrui.pdf", hash: "h" }] };
    const { plugin } = await avvia({ ...BASE, statoDocumenti: {} }, {});
    await plugin.fullSync();
    expect(cancellazioni()).toEqual([]);
  });

  it("MEDIUM: ma se QUESTO dispositivo lo conosceva (statoDocumenti), la cancellazione parte", async () => {
    rispostaInit = { ...rispostaInit, documents: [{ path: "Allegati/mio.pdf", hash: "h" }] };
    const { plugin } = await avvia({ ...BASE, statoDocumenti: { "Allegati/mio.pdf": "h" } }, {});
    await plugin.fullSync();
    expect(cancellazioni()).toEqual(["Allegati/mio.pdf.md"]);
  });

  it("🔴 M4: togliere la cartella dalla scelta non cancella nulla dal server", async () => {
    rispostaInit = { ...rispostaInit, documents: [{ path: "Allegati/vecchio.pdf", hash: "h" }] };
    const { plugin } = await avvia({ ...BASE, cartelleDocumenti: ["Altro"] }, {});
    await plugin.fullSync();
    expect(cancellazioni()).toEqual([]);
  });

  it("LOW: corsaDocumenti ricontrolla documentiAttivi() subito prima di cancellare", async () => {
    // Se qualcosa spegne l'interruttore MENTRE il giro sui documenti è ancora in corso (qui
    // simulato dalla risposta stessa del server), il passo di cancellazione — che arriva
    // DOPO — non deve partire lo stesso solo perché il controllo iniziale, ormai stantio,
    // diceva "attivo".
    rispostaInit = { ...rispostaInit, documents: [{ path: "Allegati/vecchio.pdf", hash: "h" }] };
    const { plugin } = await avvia(
      { ...BASE, statoDocumenti: { "Allegati/vecchio.pdf": "h" } },
      { "Allegati/live.pdf": "%PDF" },
    );
    esitoDocumento = () => { plugin.settings.documenti = false; return { status: 200, json: { status: "queued" } }; };
    await plugin.fullSync();
    expect(cancellazioni()).toEqual([]);
  });

  it("🔴 un 401 su un documento ferma il sync (niente raffica di 401)", async () => {
    esitoDocumento = () => ({ status: 401, json: {} });
    const { plugin } = await avvia(BASE, { "Allegati/a.pdf": "%PDF", "Allegati/b.pdf": "%PDF2" });
    await plugin.fullSync();
    expect(documentiInviati()).toHaveLength(1);
  });

  it("MEDIUM: un 402 sui documenti NON perde lo stato della NOTA già calcolato", async () => {
    // 🔴 Il difetto: `ErroreDocumento.ferma` risaliva dritto al catch ESTERNO di `fullSync`,
    // saltando il salvataggio di `state` — la nota, già spedita con successo, sarebbe
    // rientrata nel delta e ripartita da capo al prossimo sync, solo perché un documento
    // aveva risposto 402 (abbonamento/spazio, non un problema della nota).
    esitoDocumento = () => ({ status: 402, json: {} });
    const { plugin, salvataggi } = await avvia(BASE, { "Allegati/nota.md": "ciao", "Allegati/a.pdf": "%PDF" });
    await plugin.fullSync();
    const { sha256Hex } = await import("./client");
    const hashAtteso = await sha256Hex("ciao");
    const ultimo = salvataggi[salvataggi.length - 1];
    expect(ultimo.state).toEqual({ "Allegati/nota.md": hashAtteso });
  });

  it("🔴 M5: su mobile senza «Anche su mobile» nessun documento", async () => {
    Platform.isMobile = true;
    const { plugin } = await avvia(BASE, { "Allegati/a.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
  });

  it("su mobile con «Anche su mobile» acceso i documenti partono", async () => {
    Platform.isMobile = true;
    const { plugin } = await avvia({ ...BASE, documentiMobile: true }, { "Allegati/a.pdf": "%PDF" });
    await plugin.fullSync();
    expect(documentiInviati()).toHaveLength(1);
  });

  it("le note .md continuano a passare da /notes e mai da /documents", async () => {
    const { plugin } = await avvia(BASE, { "Allegati/nota.md": "ciao" });
    await plugin.fullSync();
    expect(documentiInviati()).toEqual([]);
    expect(richieste.some((r) => r.url.endsWith("/notes") && r.body!.includes("Allegati/nota.md"))).toBe(true);
  });
});

describe("eventi: documenti", () => {
  // L'attesa del debounce si salta chiamando `onDocumento` diretto; il cablaggio
  // dell'evento si misura con `attesaDocumento = 0`. Niente tick a tempo fisso: lettura,
  // sha256 e richiesta sono asincroni, e sotto carico 5 ms non bastavano (test instabile).
  beforeEach(() => { (globalThis as any).window = globalThis; });

  it("un PDF creato in una cartella scelta parte da solo", async () => {
    const { app, plugin } = await avvia(BASE, { "Allegati/nuovo.pdf": "%PDF" });
    plugin.attesaDocumento = 0;
    await app.gestori.create(file("Allegati/nuovo.pdf"));
    await vi.waitFor(() => expect(documentiInviati()).toHaveLength(1));
  });

  it("LOW: un documento oltre il limite mostra l'avviso col nome e il limite in MB", async () => {
    const { plugin } = await avvia(BASE, { "Allegati/grande.pdf": "x".repeat(1001) });
    await plugin.onDocumento(file("Allegati/grande.pdf"));
    expect(documentiInviati()).toEqual([]);
    // 1000 byte dichiarati da /init in questa suite (document_max_bytes): Math.round(1000 / 1048576) = 0.
    expect(avvisi.some((a) => a === "CloudBrain: «grande.pdf» supera il limite di 0 MB")).toBe(true);
  });

  it("🔴 un PDF creato FUORI dalle cartelle scelte non parte", async () => {
    const { app, plugin } = await avvia(BASE, { "Privato/x.pdf": "%PDF" });
    plugin.attesaDocumento = 0;
    await app.gestori.create(file("Privato/x.pdf"));
    // Il filtro scatta PRIMA del debounce: nessun invio programmato, quindi niente da attendere.
    expect(plugin.timers.size).toBe(0);
    expect(documentiInviati()).toEqual([]);
  });

  it("🔴 dopo un riavvio senza rete valgono i formati salvati: con null non parte nulla", async () => {
    impostaRisposta(() => { throw new Error("rete assente"); });
    const { plugin } = await avvia({ ...BASE, formatiDocumento: null }, { "Allegati/a.pdf": "%PDF" });
    await plugin.onDocumento(file("Allegati/a.pdf"));
    expect(documentiInviati()).toEqual([]);
  });

  it("stessi byte già accettati = non si rispedisce", async () => {
    const { plugin } = await avvia(BASE, { "Allegati/a.pdf": "%PDF" });
    await plugin.onDocumento(file("Allegati/a.pdf"));
    await plugin.onDocumento(file("Allegati/a.pdf"));
    expect(documentiInviati()).toHaveLength(1);
  });

  it("cancellare un documento in una cartella scelta cancella la sua nota sul server", async () => {
    const { app } = await avvia(BASE, {});
    await app.gestori.delete(file("Allegati/a.pdf"));
    expect(cancellazioni()).toEqual(["Allegati/a.pdf.md"]);
  });

  it("🔴 cancellare un file FUORI dalle cartelle scelte non manda nemmeno il percorso", async () => {
    const { app } = await avvia(BASE, {});
    await app.gestori.delete(file("Privato/a.pdf"));
    expect(cancellazioni()).toEqual([]);
  });

  it("rinominare = cancella il vecchio e spinge il nuovo", async () => {
    const { app } = await avvia(BASE, { "Allegati/nuovo.pdf": "%PDF" });
    await app.gestori.rename(file("Allegati/nuovo.pdf"), "Allegati/vecchio.pdf");
    expect(cancellazioni()).toEqual(["Allegati/vecchio.pdf.md"]);
    expect(documentiInviati()).toHaveLength(1);
  });

  it("le note .md seguono ancora la loro strada negli eventi", async () => {
    const { app } = await avvia(BASE, { "Allegati/n.md": "ciao" });
    await app.gestori.create(file("Allegati/n.md"));
    expect(richieste.some((r) => r.url.endsWith("/notes"))).toBe(true);
    expect(documentiInviati()).toEqual([]);
  });

  it("un documento oltre il limite non parte nemmeno dall'evento (onDocumento)", async () => {
    const { plugin } = await avvia(BASE, { "Allegati/grande.pdf": "x".repeat(1001) });
    await plugin.onDocumento(file("Allegati/grande.pdf"));
    expect(documentiInviati()).toEqual([]);
  });

  it("il server risponde 'unchanged': non è un fallimento, e con gli stessi byte non si rispedisce", async () => {
    esitoDocumento = () => ({ status: 200, json: { status: "unchanged" } });
    const { plugin } = await avvia(BASE, { "Allegati/a.pdf": "%PDF" });
    await plugin.onDocumento(file("Allegati/a.pdf"));
    await plugin.onDocumento(file("Allegati/a.pdf"));
    expect(documentiInviati()).toHaveLength(1);
  });
});

describe("item 6: guardie che devono restare rosse se tolte", () => {
  it("un file PRESENTE ma ILLEGGIBILE non finisce fra i cancellati: «presente» non dipende dalla lettura riuscita", async () => {
    // `presenti` si costruisce da `getFiles()`, PRIMA di provare a leggere: un file che sta
    // sul disco ma non si riesce a leggere (a metà scrittura, permessi, ecc.) resta
    // "presente" e non deve mai essere scambiato per "sparito".
    rispostaInit = { ...rispostaInit, documents: [{ path: "Allegati/rotto.pdf", hash: "vecchio-hash" }] };
    const { plugin } = await avvia(
      { ...BASE, statoDocumenti: { "Allegati/rotto.pdf": "vecchio-hash" } },
      { "Allegati/rotto.pdf": null }, // elencato da getFiles(), ma readBinary solleva
    );
    await plugin.fullSync();
    expect(cancellazioni()).toEqual([]);
  });

  it("un documento denylistato ma noto e sparito dal disco non si cancella: l'esclusione vale anche per il delete", async () => {
    rispostaInit = {
      ...rispostaInit,
      documents: [{ path: "Allegati/segreto.pdf", hash: "h" }],
      denylist: ["Allegati/segreto.pdf"],
    };
    const { plugin } = await avvia({ ...BASE, statoDocumenti: { "Allegati/segreto.pdf": "h" } }, {});
    await plugin.fullSync();
    expect(cancellazioni()).toEqual([]);
  });

  it("un /init SENZA campi documenti dopo uno che li aveva: formatiDocumento torna null e i push successivi si fermano", async () => {
    const { plugin } = await avvia(BASE, { "Allegati/nuovo.pdf": "%PDF" });
    expect(plugin.settings.formatiDocumento).toEqual(FORMATI); // da /init in onload
    rispostaInit = { known: [], denylist: [] }; // il server smette di dichiarare i documenti
    await (plugin as any).aggiornaDenylist();
    expect(plugin.settings.formatiDocumento).toBeNull();
    await plugin.onDocumento(file("Allegati/nuovo.pdf"));
    expect(documentiInviati()).toEqual([]);
  });
});

describe("rinominare una cartella scelta (HIGH)", () => {
  // Obsidian spara un evento `rename` per la cartella e uno per OGNI file al suo interno,
  // in ordine non garantito. Senza il fix, ogni figlio diventava un /delete del vecchio
  // percorso (dentro la cartella scelta) e nessun push del nuovo (fuori) — e
  // `cartelleDocumenti` restava col nome vecchio: tutti i documenti sparivano dal server.

  it("l'evento della CARTELLA riscrive `cartelleDocumenti` col nuovo nome", async () => {
    const { plugin, app } = await avvia(BASE, {}, new Set(["Fatture"]));
    const cartella = new TFolder();
    cartella.path = "Fatture";
    await app.gestori.rename(cartella, "Allegati");
    expect(plugin.settings.cartelleDocumenti).toEqual(["Fatture"]);
  });

  it("l'evento di un FIGLIO arrivato PRIMA della cartella: push del nuovo, delete del vecchio, cartella rinominata", async () => {
    // La cartella "Allegati" non esiste più quando arriva l'evento del figlio: è il
    // segnale che è stata rinominata/spostata in "Fatture", e non che un file è stato
    // spostato fuori da una cartella ancora viva.
    const { plugin, app } = await avvia(BASE, { "Fatture/x.pdf": "%PDF" }, new Set(["Fatture"]));
    await app.gestori.rename(file("Fatture/x.pdf"), "Allegati/x.pdf");
    expect(documentiInviati().map((r) => /name="path"\r\n\r\n([^\r]*)/.exec(r.body!)![1])).toEqual(["Fatture/x.pdf"]);
    expect(cancellazioni()).toEqual(["Allegati/x.pdf.md"]);
    expect(plugin.settings.cartelleDocumenti).toEqual(["Fatture"]);
  });

  it("un singolo file spostato fuori da una cartella scelta ANCORA ESISTENTE non rinomina la cartella", async () => {
    const { plugin, app } = await avvia(BASE, { "Privato/x.pdf": "%PDF" }, new Set(["Allegati"]));
    await app.gestori.rename(file("Privato/x.pdf"), "Allegati/x.pdf");
    expect(cancellazioni()).toEqual(["Allegati/x.pdf.md"]);
    expect(documentiInviati()).toEqual([]); // "Privato" non è scelta: il nuovo non parte
    expect(plugin.settings.cartelleDocumenti).toEqual(["Allegati"]);
  });

  it("🔴 cartella PRIMA dei figli: il vecchio percorso già spinto si cancella, niente doppioni sul server", async () => {
    // Dopo l'evento della cartella la scelta dice già "Fatture": "Allegati/x.pdf" sembra
    // fuori, e senza questa regola restava sul server accanto a "Fatture/x.pdf" per sempre
    // (il sync completo non lo tocca: non è più dentro una cartella scelta).
    const { app } = await avvia(
      { ...BASE, statoDocumenti: { "Allegati/x.pdf": "h" } },
      { "Fatture/x.pdf": "%PDF" }, new Set(["Fatture"]),
    );
    const cartella = new TFolder();
    cartella.path = "Fatture";
    await app.gestori.rename(cartella, "Allegati");
    await app.gestori.rename(file("Fatture/x.pdf"), "Allegati/x.pdf");
    expect(documentiInviati()).toHaveLength(1);
    expect(cancellazioni()).toEqual(["Allegati/x.pdf.md"]);
  });

  it("🔴 un percorso mai spinto e fuori dalle cartelle non esce nemmeno col rename", async () => {
    const { app } = await avvia(BASE, { "Privato/b.pdf": "%PDF" }, new Set(["Allegati"]));
    await app.gestori.rename(file("Privato/b.pdf"), "Privato/a.pdf");
    expect(cancellazioni()).toEqual([]);
    expect(documentiInviati()).toEqual([]);
  });
});

describe("scelta delle cartelle", () => {
  it("il menu contestuale su una cartella la aggiunge, e al secondo giro la toglie", async () => {
    const { plugin, app } = await avvia({ ...BASE, cartelleDocumenti: [] }, {});
    const { TFolder, Menu } = await import("obsidian");
    const cartella = new TFolder();
    cartella.path = "Fatture";
    const m1 = new Menu() as any;
    app.menu["file-menu"](m1, cartella);
    expect(m1.voci[0].titolo).toBe("Includi documenti in CloudBrain");
    await m1.voci[0].azione();
    expect(plugin.settings.cartelleDocumenti).toEqual(["Fatture"]);
    const m2 = new Menu() as any;
    app.menu["file-menu"](m2, cartella);
    expect(m2.voci[0].titolo).toBe("Escludi documenti da CloudBrain");
    await m2.voci[0].azione();
    expect(plugin.settings.cartelleDocumenti).toEqual([]);
  });

  it("su un file (non cartella) il menu non aggiunge voci", async () => {
    const { app } = await avvia(BASE, {});
    const { Menu } = await import("obsidian");
    const m = new Menu() as any;
    app.menu["file-menu"](m, file("Allegati/a.pdf"));
    expect(m.voci).toEqual([]);
  });

  it("scegliere la radice del vault non diventa «tutto il vault»", async () => {
    const { plugin } = await avvia({ ...BASE, cartelleDocumenti: [] }, {});
    await plugin.alternaCartella("/");
    expect(plugin.settings.cartelleDocumenti).toEqual([]);
  });

  it("LOW: il menu non aggiunge voci sulla cartella RADICE del vault (\"scegliere tutto\" non è un'opzione)", async () => {
    const { app } = await avvia(BASE, {});
    const radice = new TFolder();
    radice.path = "/";
    const m = new Menu() as any;
    app.menu["file-menu"](m, radice);
    expect(m.voci).toEqual([]);
  });
});

describe("LOW: normalizzazione di cartelleDocumenti al caricamento", () => {
  it("spazi, slash ai bordi, voci vuote e la radice spariscono; i duplicati si uniscono", async () => {
    const { plugin } = await avvia(
      { ...BASE, cartelleDocumenti: ["Allegati/", "", "/", " Allegati ", "Fatture"] },
      {},
    );
    expect(plugin.settings.cartelleDocumenti).toEqual(["Allegati", "Fatture"]);
  });
});

describe("cartella di configurazione", () => {
  it("🔴 la cartella di vault.configDir non esce mai, qualunque sia il suo nome", async () => {
    const { plugin } = await avvia(
      { ...BASE, ignore: "", cartelleDocumenti: [".config-personale"] },
      { ".config-personale/workspace.md": "x", ".config-personale/plugins/a/icona.png": "PNG" },
    );
    await plugin.fullSync();
    expect(richieste.some((r) => r.body?.includes(".config-personale/"))).toBe(false);
  });
});
