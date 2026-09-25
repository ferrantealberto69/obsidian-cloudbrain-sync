import {
  App, Plugin, PluginSettingTab, Setting, TFile, TFolder, Notice, Platform, FuzzySuggestModal, Menu, TAbstractFile,
} from "obsidian";
import { CloudBrainAPI, ErroreDocumento, type RispostaInit } from "./api";
import { sha256Hex, computeDelta, chunk, isDenied, isIgnored, parseIgnore, DEFAULT_IGNORE } from "./client";
import {
  CAPACITA_DOCUMENTI, ESITI_DEFINITIVI, MAX_PATH_PER_CANCELLAZIONE, daCancellare, dentroLeCartelle,
  èDocumento, normalizzaCartella, notaDelDocumento, sha256DeiByte, type DocumentoNoto,
} from "./documenti";

/** `catch` tipa l'errore `unknown` (strict mode): qui si estrae un testo mostrabile
 *  senza accedere a `.message` su un valore che potrebbe non essere un `Error`. */
function messaggioErrore(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface Settings {
  endpoint: string;
  apiKey: string;
  ignore: string;                 // glob separati da virgola
  state: Record<string, string>;  // path -> hash (persistito)
  denylist: string[];             // regole del vault, PERSISTITE — vedi `aggiornaDenylist`
  // --- documenti (spec 2026-09-25): tutto spento finché l'utente non sceglie ---
  documenti: boolean;                       // interruttore generale
  cartelleDocumenti: string[];              // opt-in: vuoto = nessun documento letto
  documentiMobile: boolean;                 // su mobile serve anche questo
  statoDocumenti: Record<string, string>;   // path -> hash dei BYTE accettati dal server
  rifiutati: Record<string, string>;        // path -> hash rifiutato in modo definitivo
  formatiDocumento: string[] | null;        // ultima /init.document_formats; null = mai dichiarati
  maxByteDocumento: number;                 // ultima /init.document_max_bytes
}

/**
 * I valori di partenza, come funzione e non come costante di modulo.
 *
 * 🔴 Era un oggetto solo, condiviso: `Object.assign({}, DEFAULTS, …)` copia `state` PER
 * RIFERIMENTO, e `onChange` ci scrive dentro (`this.settings.state[path] = hash`). Lo stato
 * di sync sopravviveva così a un `loadData()` che non lo conteneva, e una nota poteva
 * risultare «invariata» sulla base di un hash che nessuno aveva mai salvato su disco. Una
 * copia nuova a ogni avvio costa nulla e toglie di mezzo un'intera classe di sorprese.
 */
function predefiniti(): Settings {
  return {
    endpoint: "https://cloudbrain.it",
    apiKey: "",
    ignore: DEFAULT_IGNORE,
    state: {},
    denylist: [],
    documenti: false,
    cartelleDocumenti: [],
    documentiMobile: false,
    statoDocumenti: {},
    rifiutati: {},
    formatiDocumento: null,
    maxByteDocumento: 0,
  };
}

export default class CloudBrainSync extends Plugin {
  settings!: Settings;
  private api!: CloudBrainAPI;
  private timers = new Map<string, number>();
  /** Attesa prima di spedire un documento creato/modificato: un PDF si scrive in più passi. */
  attesaDocumento = 3000;

  async onload() {
    await this.loadSettings();
    this.rebuildApi();
    // 🔴 La denylist va caricata PRIMA di registrare gli eventi incrementali, non al primo
    // full sync. Vedi `aggiornaDenylist`: senza, il filtro resta vuoto fino a un sync
    // manuale, e nel frattempo ogni salvataggio spinge al server note che il vault esclude.
    await this.aggiornaDenylist();
    this.addSettingTab(new CBSettingTab(this.app, this));
    this.addCommand({
      // Né id né nome ripetono «CloudBrain»: Obsidian antepone già il nome del plugin
      // (regola di revisione dello store).
      id: "full-sync",
      name: "Sincronizza tutto adesso",
      callback: () => this.fullSync(),
    });

    // Menu contestuale sulle cartelle: il modo più diretto di scegliere dove leggere i documenti.
    this.registerEvent(this.app.workspace.on("file-menu", (menu: Menu, f: TAbstractFile) => {
      if (!(f instanceof TFolder)) return;
      // La radice del vault non si sceglie mai (vedi `alternaCartella`): niente voce di
      // menu che suggerirebbe il contrario.
      if (!normalizzaCartella(f.path)) return;
      const scelta = this.settings.cartelleDocumenti.includes(normalizzaCartella(f.path));
      menu.addItem((voce) => voce
        .setTitle(scelta ? "Escludi documenti da CloudBrain" : "Includi documenti in CloudBrain")
        .setIcon("cloud-upload")
        .onClick(() => this.alternaCartella(f.path)));
    }));

    // Eventi incrementali (dopo il layout, per evitare un burst all'avvio).
    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on("create", (f) =>
        this.èNota(f) ? this.onChange(f) : this.onDocumentoDebounced(f)));
      this.registerEvent(this.app.vault.on("modify", (f) =>
        this.èNota(f) ? this.onChangeDebounced(f) : this.onDocumentoDebounced(f)));
      this.registerEvent(this.app.vault.on("delete", (f) => this.onDelete(f.path)));
      this.registerEvent(this.app.vault.on("rename", (f, oldPath) => this.onRename(f, oldPath)));
    });
  }

  onunload() {
    // Ferma i debounce pendenti così nessun invio parte dopo lo scarico del plugin.
    for (const id of this.timers.values()) window.clearTimeout(id);
    this.timers.clear();
  }

  rebuildApi() {
    this.api = new CloudBrainAPI(this.settings.endpoint.replace(/\/$/, ""), this.settings.apiKey);
  }

  /**
   * Riallinea la denylist del vault a quella del server, e la lascia su disco.
   *
   * 🔴 Il difetto che chiude: la lista viveva solo in memoria e la riempiva solo `fullSync()`.
   * Chi riapriva Obsidian ripartiva con la lista vuota, e da lì ogni `create`/`modify`
   * incrementale spingeva al server anche le note escluse di proposito — con dentro il loro
   * contenuto. Bastava salvare un file: nessun errore, nessun avviso.
   *
   * Due decisioni, entrambe nella direzione «fallire chiusi»:
   * — si PERSISTE, così un avvio senza rete conserva l'ultima lista conosciuta invece di
   *   ripartire da zero (una semplice chiamata dentro `onload` non basterebbe: offline il
   *   buco si riaprirebbe identico);
   * — un errore qui non blocca l'avvio ma NON svuota nulla: si tiene ciò che si sa.
   *
   * Senza chiave API non si chiama il server: eviterebbe solo di collezionare 401 a ogni
   * apertura di Obsidian, e senza chiave non parte comunque nessuna nota.
   */
  private async aggiornaDenylist(): Promise<void> {
    if (!this.settings.apiKey) return;
    try {
      const risposta = await this.api.init([CAPACITA_DOCUMENTI]);
      if (Array.isArray(risposta.denylist)) this.settings.denylist = risposta.denylist;
      this.ricordaFormati(risposta);
      await this.saveSettings();
    } catch {
      // Rete assente o server vecchio: resta valida la lista su disco. Silenzioso di
      // proposito — un avviso a ogni avvio offline è rumore, e il comportamento è corretto.
    }
  }

  /** I campi dei documenti di una `/init`. Assenti = il server non vuole documenti
   *  (interruttore spento lassù): `formatiDocumento` torna `null` e gli eventi si fermano. */
  private ricordaFormati(r: RispostaInit): void {
    this.settings.formatiDocumento = Array.isArray(r.document_formats) ? r.document_formats : null;
    this.settings.maxByteDocumento = typeof r.document_max_bytes === "number" ? r.document_max_bytes : 0;
  }

  private ignoredGlobs(): string[] {
    return parseIgnore(this.settings.ignore);
  }

  private isIgnored(path: string): boolean {
    // Preferenza locale (rumore) OPPURE regola del vault: in entrambi i casi la nota
    // non parte — né dal full sync né dagli eventi incrementali.
    return this.èConfigurazione(path) || isIgnored(path, this.ignoredGlobs())
      || isDenied(path, this.settings.denylist);
  }

  /** La cartella di configurazione di Obsidian non esce mai. Il nome si legge da
   *  `vault.configDir` e non si scrive fisso: l'utente può averla chiamata diversamente
   *  da `.obsidian` (e lo store lo pretende). */
  private èConfigurazione(path: string): boolean {
    const cd = this.app.vault.configDir;
    return !!cd && (path === cd || path.startsWith(cd + "/"));
  }

  private mdFiles(): TFile[] {
    return this.app.vault.getMarkdownFiles().filter((f) => !this.isIgnored(f.path));
  }

  async fullSync() {
    if (!this.settings.apiKey) { new Notice("CloudBrain: imposta la API key"); return; }
    new Notice("CloudBrain: sync in corso…");
    try {
      // 1) hash locali
      const local: Record<string, string> = {};
      for (const f of this.mdFiles()) local[f.path] = await sha256Hex(await this.app.vault.read(f));
      // 2) delta vs server. La denylist del vault esce dal delta PRIMA di leggere il
      //    contenuto: i byte esclusi non attraversano la rete. Il server li scarterebbe
      //    comunque ('blocked'), ma una nota bloccata non entra in cb_files, quindi non
      //    torna mai da /init e rientrerebbe nel delta a OGNI sync, all'infinito.
      const risposta = await this.api.init([CAPACITA_DOCUMENTI]);
      const { known, denylist } = risposta;
      this.ricordaFormati(risposta);
      // La lista arriva già da questa stessa `/init`: si scrive dove la leggono anche gli
      // eventi incrementali, e resta su disco per il prossimo avvio.
      this.settings.denylist = Array.isArray(denylist) ? denylist : [];
      for (const path of Object.keys(local)) {
        if (isDenied(path, this.settings.denylist)) delete local[path];
      }
      const delta = computeDelta(local, known);
      // 3) nuovo stato: parte dalle note GIÀ note e invariate (non nell'upsert);
      //    le note spinte con successo si aggiungono batch per batch. Una nota che
      //    fallisce NON entra nello stato → al prossimo sync rientra nel delta e
      //    viene ritentata (il server è la fonte di verità via computeDelta).
      const upsertSet = new Set(delta.upsert);
      const newState: Record<string, string> = {};
      for (const path of Object.keys(local)) {
        if (!upsertSet.has(path)) newState[path] = local[path];
      }
      // 4) upsert batch RESILIENTE: un batch fallito (timeout/500) non aborta gli
      //    altri. Batch piccoli (10) → richieste più leggere, meno timeout sotto
      //    carico di embedding.
      let failed = 0;
      for (const group of chunk(delta.upsert, 10)) {
        try {
          const notes = await Promise.all(group.map(async (path) => {
            // `instanceof` invece del cast: il path viene da `mdFiles()`, quindi è
            // sempre una nota — ma se sparisse fra l'hash e qui, l'errore finisce
            // nel catch del batch (contato fra i `failed`) invece di un `undefined`
            // silenzioso passato a `vault.read`.
            const af = this.app.vault.getAbstractFileByPath(path);
            if (!(af instanceof TFile)) throw new Error(`CloudBrain: nota non trovata: ${path}`);
            const content = await this.app.vault.read(af);
            return { path, content, hash: local[path] };
          }));
          await this.api.upsert(notes);
          for (const n of notes) newState[n.path] = n.hash;
        } catch {
          failed += group.length;
        }
      }
      // 5) delete dei file spariti localmente (best-effort: se fallisce si ritenta)
      if (delta.delete.length) {
        try { await this.api.delete(delta.delete); }
        catch { /* ritentato al prossimo sync */ }
      }
      // 6) persist stato NOTE + salva PRIMA del passo documenti.
      //
      // 🔴 Il difetto che questo chiude: un 401/402/403 su un documento (`ErroreDocumento`
      // con `ferma`) risaliva dritto al catch ESTERNO di questo metodo, SALTANDO questo
      // salvataggio — la nota, già spedita con successo qui sopra, sarebbe rientrata nel
      // delta e ripartita da capo al sync successivo, solo perché un documento aveva
      // risposto con un problema di ABBONAMENTO o SPAZIO, non della nota.
      this.settings.state = newState;
      await this.saveSettings();
      // 5-bis) documenti: solo se l'utente li ha accesi e il server li vuole. Un errore
      // "ferma" si segnala e si esce: lo stato appena salvato sopra resta valido, e si
      // salva di nuovo per non perdere gli aggiornamenti a `statoDocumenti`/`rifiutati`
      // fatti PRIMA dello stop (i documenti spediti con successo prima del 401/402/403).
      let doc = { inviati: 0, invariati: 0, cancellati: 0, falliti: 0, troppoGrandi: 0 };
      try {
        doc = await this.corsaDocumenti(Array.isArray(risposta.documents) ? risposta.documents : []);
      } catch (e) {
        if (e instanceof ErroreDocumento) {
          await this.saveSettings();
          new Notice(`CloudBrain: documenti fermati — HTTP ${e.status}`);
          return;
        }
        throw e;
      }
      failed += doc.falliti;
      const st = await this.api.status();
      let docTesto = doc.inviati || doc.invariati ? `, ${doc.inviati + doc.invariati} documenti` : "";
      // A parte dai `falliti`: rilanciare il sync non farà passare un file che è, e resta,
      // oltre il limite dichiarato dal server.
      if (doc.troppoGrandi) docTesto += `, ${doc.troppoGrandi} documenti oltre il limite`;
      if (failed) {
        new Notice(`CloudBrain: ${st.notesIndexed} note indicizzate${docTesto} — ${failed} da riprovare, rilancia il sync`);
      } else {
        new Notice(`CloudBrain: ${st.notesIndexed} note indicizzate${docTesto}`);
      }
    } catch (e) {
      new Notice(`CloudBrain: errore ${messaggioErrore(e)}`);
    }
  }

  private async onChange(f: TAbstractFile) {
    if (!(f instanceof TFile) || f.extension !== "md" || this.isIgnored(f.path)) return;
    try {
      const content = await this.app.vault.read(f);
      const hash = await sha256Hex(content);
      if (this.settings.state[f.path] === hash) return; // invariato
      await this.api.upsert([{ path: f.path, content, hash }]);
      this.settings.state[f.path] = hash;
      await this.saveSettings();
    } catch (e) { new Notice(`CloudBrain: ${messaggioErrore(e)}`); }
  }

  private onChangeDebounced(f: TAbstractFile) {
    if (!(f instanceof TFile)) return;
    const prev = this.timers.get(f.path);
    if (prev) window.clearTimeout(prev);
    // `void`: il timeout non può essere `await`ato, e `onChange` gestisce già i suoi
    // errori con un `Notice` (nessuna promessa lasciata a metà in silenzio).
    this.timers.set(f.path, window.setTimeout(() => { this.timers.delete(f.path); void this.onChange(f); }, 1500));
  }

  private async onDelete(path: string) {
    if (!path.endsWith(".md")) return this.documentoCancellato(path);
    if (this.isIgnored(path)) return;
    try {
      await this.api.delete([path]);
      delete this.settings.state[path];
      await this.saveSettings();
    } catch (e) { new Notice(`CloudBrain: ${messaggioErrore(e)}`); }
  }

  /**
   * Rinomina una cartella scelta: Obsidian spara un evento `rename` per la cartella E uno
   * per OGNI file al suo interno, in ordine NON garantito.
   *
   * 🔴 Il difetto che questo chiude: prima del fix, ogni figlio diventava un `onDelete`
   * del vecchio percorso (dentro la cartella scelta → cancellazione vera) e nessun push
   * del nuovo (fuori dalla cartella scelta, che nel frattempo ha ancora il nome vecchio) —
   * e `cartelleDocumenti` restava col nome vecchio per sempre. Risultato: tutti i documenti
   * sparivano dal server e il sync si fermava in silenzio, perché nessun errore veniva
   * sollevato da nessuna parte.
   *
   * Due casi, entrambi PRIMA di toccare i documenti:
   * (b) l'evento È la cartella (`f instanceof TFolder`): si rinomina la voce in
   *     `cartelleDocumenti` e si esce — i figli si sistemano da sé quando arriva il LORO
   *     evento (ricadono nel caso (c), oppure sono già stati processati dal caso (c) se
   *     sono arrivati prima).
   * (c) l'evento è un FIGLIO e la sua cartella scelta non esiste più
   *     (`getAbstractFileByPath` torna `null`): è arrivato PRIMA dell'evento della
   *     cartella. Si ricostruisce il nuovo nome della cartella dal path del figlio e si
   *     rinomina subito, così il documento (elaborato subito dopo, più in basso) vede la
   *     cartella già aggiornata.
   *
   * Un file spostato FUORI da una cartella scelta ma ancora esistente (non rinominata) non
   * deve toccare `cartelleDocumenti`: qui la cartella C esiste ancora, quindi il caso (c)
   * non scatta — è la garanzia che il fix non scambi «un file spostato» per «una cartella
   * rinominata».
   */
  private async onRename(f: TAbstractFile, oldPath: string) {
    if (f instanceof TFolder) {
      await this.rinominaCartelleScelte(oldPath, f.path);
      return;
    }
    if (f instanceof TFile && f.extension === "md") {
      // Nota: comportamento invariato, delete(old) + upsert(new).
      await this.onDelete(oldPath);
      await this.onChange(f);
      return;
    }
    // Documento: l'idoneità del VECCHIO path si misura PRIMA di correggere eventualmente
    // la cartella scelta — dopo la correzione il vecchio prefisso non è più nell'elenco e
    // sembrerebbe sempre «fuori», anche quando il documento andava davvero cancellato.
    // Vale anche un vecchio percorso che QUESTO dispositivo ha già spinto (`statoDocumenti`):
    // se l'evento della cartella è arrivato prima, la scelta dice già il nome nuovo e il
    // vecchio sembra «fuori» — ma il server lo conosce, e lasciarlo lì è un doppione eterno.
    // Mandarne il percorso non rivela niente di nuovo; senza documenti attivi, comunque no.
    const vecchioSpingibile = this.documentoSpingibile(oldPath)
      || (this.documentiAttivi() && oldPath in this.settings.statoDocumenti);
    for (const c of this.settings.cartelleDocumenti) {
      if (!(oldPath === c || oldPath.startsWith(c + "/"))) continue;
      if (this.app.vault.getAbstractFileByPath(c) !== null) continue; // la cartella esiste ancora: non è lei la rinominata
      const resto = oldPath.slice(c.length);
      const newPath = f instanceof TFile ? f.path : oldPath;
      if (!newPath.endsWith(resto)) continue;
      const cNuova = newPath.slice(0, newPath.length - resto.length);
      await this.rinominaCartelleScelte(c, cNuova);
      break; // una sola cartella scelta può contenere questo path
    }
    const nuovoSpingibile = f instanceof TFile && this.documentoSpingibile(f.path);
    // Push il NUOVO prima di cancellare il VECCHIO: il server non resta mai vuoto nel
    // mezzo (spec item 1d). Ognuno dei due passi è no-op se non idoneo.
    // Nessun cast: `nuovoSpingibile` è `f instanceof TFile && …`, e TS restringe `f`
    // a `TFile` qui dentro seguendo quella stessa condizione (aliased narrowing).
    if (nuovoSpingibile) await this.onDocumento(f);
    if (vecchioSpingibile) await this.eliminaDocumento(oldPath);
  }

  /** Riscrive ogni voce di `cartelleDocumenti` uguale a `vecchio` o dentro il suo
   *  sottoalbero, col prefisso `nuovo`. Persiste subito: senza, un riavvio prima del
   *  prossimo salvataggio tornerebbe al nome vecchio. */
  private async rinominaCartelleScelte(vecchio: string, nuovo: string): Promise<void> {
    if (vecchio === nuovo) return;
    let cambiato = false;
    this.settings.cartelleDocumenti = this.settings.cartelleDocumenti.map((c) => {
      if (c === vecchio) { cambiato = true; return nuovo; }
      if (c.startsWith(vecchio + "/")) { cambiato = true; return nuovo + c.slice(vecchio.length); }
      return c;
    });
    if (cambiato) await this.saveSettings();
  }

  private èNota(f: unknown): boolean {
    return f instanceof TFile && f.extension === "md";
  }

  private onDocumentoDebounced(f: unknown) {
    if (!(f instanceof TFile) || !this.documentoSpingibile(f.path)) return;
    const prev = this.timers.get(f.path);
    if (prev) window.clearTimeout(prev);
    this.timers.set(f.path, window.setTimeout(() => {
      this.timers.delete(f.path);
      void this.onDocumento(f);
    }, this.attesaDocumento));
  }

  /** Un documento cambiato: letto, confrontato con l'ultimo hash accettato, spedito. */
  async onDocumento(f: TFile) {
    if (!this.documentoSpingibile(f.path)) return;
    try {
      const dati = await this.app.vault.readBinary(f);
      const max = this.settings.maxByteDocumento;
      if (max > 0 && dati.byteLength > max) {
        // Qui, a differenza del full sync, l'utente ha appena toccato QUESTO file: un
        // avviso subito gli dice perché non è partito, invece di un silenzio che sembra un
        // bug. Il nome, non l'intero percorso: basta a riconoscere il file.
        const nome = f.path.split("/").pop() || f.path;
        new Notice(`CloudBrain: «${nome}» supera il limite di ${Math.round(max / 1048576)} MB`);
        return;
      }
      const hash = await sha256DeiByte(dati);
      if (this.settings.statoDocumenti[f.path] === hash || this.settings.rifiutati[f.path] === hash) return;
      await this.spingiDocumento(f.path, dati, hash);
      await this.saveSettings();
    } catch (e) { new Notice(`CloudBrain: ${messaggioErrore(e)}`); }
  }

  /** Cancellazione di un documento: solo dentro le cartelle scelte, solo se è un formato
   *  dichiarato. Fuori, nemmeno il percorso esce dal computer. */
  private async documentoCancellato(path: string) {
    if (!this.documentoSpingibile(path)) return;
    await this.eliminaDocumento(path);
  }

  /** La cancellazione vera e propria, SENZA il controllo di idoneità: usata anche da
   *  `onRename`, dove l'idoneità del vecchio path va misurata PRIMA di un'eventuale
   *  correzione di `cartelleDocumenti` (vedi sopra). */
  private async eliminaDocumento(path: string): Promise<void> {
    try {
      await this.api.delete([notaDelDocumento(path)]);
      delete this.settings.statoDocumenti[path];
      delete this.settings.rifiutati[path];
      await this.saveSettings();
    } catch (e) { new Notice(`CloudBrain: ${messaggioErrore(e)}`); }
  }

  /** I documenti sono accesi per QUESTO dispositivo: interruttore, e su mobile anche il suo. */
  private documentiAttivi(): boolean {
    if (!this.settings.documenti) return false;
    if (Platform.isMobile && !this.settings.documentiMobile) return false;
    return this.settings.cartelleDocumenti.length > 0 && this.settings.formatiDocumento !== null;
  }

  /** Regola della spec §5, passi 1–5: nessun byte letto qui.
   *
   * 🔴 Il server blocca un documento se è denylistato il path GREZZO oppure la sua NOTA
   * (`path + ".md"`, la voce che il RAG indicizza davvero) — vedi `notaDelDocumento`. Il
   * client controllava solo il primo: un PDF bloccato per la seconda ragione veniva
   * rispedito a ogni sync, per sempre, senza mai riuscire (il server risponde `blocked` ma
   * quell'esito non rientra in `ESITI_DEFINITIVI`, quindi non si fermava da solo). */
  private documentoSpingibile(path: string): boolean {
    return this.documentiAttivi()
      && èDocumento(path, this.settings.formatiDocumento)
      && dentroLeCartelle(path, this.settings.cartelleDocumenti)
      && !this.isIgnored(path)
      && !isDenied(notaDelDocumento(path), this.settings.denylist);
  }

  /** Un documento, una richiesta. Solleva solo sugli stop (401/403/402). */
  private async spingiDocumento(path: string, dati: ArrayBuffer, hash: string): Promise<"ok" | "fallito"> {
    try {
      const r = await this.api.upsertDocument(path, dati);
      if (r?.status === "queued" || r?.status === "unchanged") {
        this.settings.statoDocumenti[path] = hash;
        delete this.settings.rifiutati[path];
        return "ok";
      }
      if (ESITI_DEFINITIVI.has(r?.status)) this.settings.rifiutati[path] = hash;
      return "fallito";
    } catch (e) {
      if (e instanceof ErroreDocumento && e.ferma) throw e;
      return "fallito";
    }
  }

  /**
   * La parte «documenti» del sync completo: filtri prima di leggere, hash dei byte, delta
   * contro `/init.documents`, invio uno alla volta, cancellazioni dentro le cartelle scelte.
   */
  private async corsaDocumenti(noti: DocumentoNoto[]) {
    const esito = { inviati: 0, invariati: 0, cancellati: 0, falliti: 0, troppoGrandi: 0 };
    if (!this.documentiAttivi()) return esito;
    const tutti = this.app.vault.getFiles();
    const presenti = new Set(tutti.map((f: TFile) => f.path)); // sul disco = non si cancella
    const hashNoti = new Map(noti.map((d) => [d.path, d.hash]));
    for (const f of tutti) {
      if (f.extension === "md" || !this.documentoSpingibile(f.path)) continue;
      let dati: ArrayBuffer;
      try { dati = await this.app.vault.readBinary(f); }
      catch { continue; } // illeggibile: saltato, e resta in `presenti` → non cancellato
      const max = this.settings.maxByteDocumento;
      // Oltre il limite non è un fallimento «da riprovare»: senza cambiare il file non
      // passerà MAI, quindi si conta a parte (vedi il messaggio finale) invece di finire
      // fra i `falliti`, che promettono che rilanciare il sync possa bastare.
      if (max > 0 && dati.byteLength > max) { esito.troppoGrandi++; continue; }
      const hash = await sha256DeiByte(dati);
      if (hashNoti.get(f.path) === hash) {
        this.settings.statoDocumenti[f.path] = hash;
        esito.invariati++;
      } else if (this.settings.rifiutati[f.path] === hash) {
        esito.invariati++;
      } else if ((await this.spingiDocumento(f.path, dati, hash)) === "ok") {
        esito.inviati++;
      } else {
        esito.falliti++;
      }
    }
    // 🔴 Un dispositivo SECONDARIO (telefono con la sync degli allegati spenta) vede in
    // `/init.documents` i documenti spinti da QUALSIASI dispositivo, non solo dal suo.
    // "Sparito dal disco" da solo non basta per cancellare: qui si cancella solo ciò che
    // QUESTO dispositivo conosce — `statoDocumenti`, scritto al push riuscito e quando
    // l'hash coincideva già col server (vedi sopra). Altrimenti un documento che questo
    // dispositivo non ha mai avuto sparirebbe dal server al primo sync.
    //
    // Si ricontrolla `documentiAttivi()` qui, subito prima di cancellare: il giro sopra è
    // asincrono file per file, e se qualcosa spegne l'interruttore mentre è in corso, il
    // controllo fatto in cima a questo metodo è ormai stantio. Cancellare comunque
    // significherebbe agire con un consenso che nel frattempo è stato ritirato.
    if (!this.documentiAttivi()) return esito;
    const conosciutiQui = (p: string) => Object.prototype.hasOwnProperty.call(this.settings.statoDocumenti, p);
    const sparite = daCancellare(noti, presenti, this.settings.cartelleDocumenti, (p) => this.isIgnored(p))
      .filter(conosciutiQui);
    for (const gruppo of chunk(sparite, MAX_PATH_PER_CANCELLAZIONE)) {
      try {
        await this.api.delete(gruppo.map(notaDelDocumento));
        for (const p of gruppo) { delete this.settings.statoDocumenti[p]; delete this.settings.rifiutati[p]; }
        esito.cancellati += gruppo.length;
      } catch { /* ritentato al prossimo sync */ }
    }
    return esito;
  }

  /** Aggiunge la cartella se non c'è, la toglie se c'è. La radice (`""`/`"/"`) non si
   *  sceglie: vorrebbe dire «tutto il vault», proprio ciò che l'opt-in per cartelle evita. */
  async alternaCartella(cartella: string) {
    const c = normalizzaCartella(cartella);
    if (!c) return;
    const elenco = this.settings.cartelleDocumenti;
    this.settings.cartelleDocumenti = elenco.includes(c) ? elenco.filter((x) => x !== c) : [...elenco, c];
    await this.saveSettings();
  }

  async loadSettings() {
    // `loadData()` è tipato `any` da Obsidian: il dato su disco è di fiducia zero (una
    // versione precedente del plugin, o un file toccato a mano) — il cast dichiara solo
    // la FORMA attesa, la copia sotto resta uno spread esplicito campo per campo.
    const salvati = (await this.loadData()) as Partial<Settings> | null;
    this.settings = { ...predefiniti(), ...(salvati ?? {}) };
    // Normalizza `cartelleDocumenti` così com'è arrivata da disco: una versione precedente
    // del plugin (o un file di impostazioni modificato a mano) può contenerla con spazi,
    // slash ai bordi, voci vuote o la radice — nessuna delle quali `alternaCartella`
    // scriverebbe mai da sola, ma che qui varrebbero comunque come cartelle scelte.
    const viste = new Set<string>();
    const normalizzate: string[] = [];
    for (const grezza of this.settings.cartelleDocumenti) {
      const c = normalizzaCartella(grezza);
      if (!c || viste.has(c)) continue;
      viste.add(c);
      normalizzate.push(c);
    }
    this.settings.cartelleDocumenti = normalizzate;
  }
  async saveSettings() { await this.saveData(this.settings); }
}

/** Scelta di una cartella del vault per nome, come «Sposta file» di Obsidian. */
class SceltaCartella extends FuzzySuggestModal<TFolder> {
  // `void | Promise<void>`: il chiamante in `CBSettingTab` passa un callback `async`
  // (salva le impostazioni prima di richiudere) — il tipo dichiarava solo `void`,
  // promettendo una sincronia che l'implementazione non rispettava.
  constructor(app: App, private scelta: (c: TFolder) => void | Promise<void>) {
    super(app);
    this.setPlaceholder("Cartella da cui leggere i documenti");
  }
  getItems(): TFolder[] {
    return this.app.vault.getAllLoadedFiles()
      .filter((f: TAbstractFile): f is TFolder => f instanceof TFolder && f.path !== "/");
  }
  getItemText(c: TFolder): string { return c.path; }
  // `onChooseItem` deve restituire `void` (contratto di `FuzzySuggestModal`): `void`
  // qui ignora esplicitamente l'eventuale promessa, non la lascia fluttuante in silenzio.
  onChooseItem(c: TFolder): void { void this.scelta(c); }
}

/**
 * `getSettingDefinitions()` NON è implementato qui, di proposito.
 *
 * Il set di controlli dichiarativi (`SettingControl` in obsidian.d.ts: toggle, dropdown,
 * text, textarea, number, file, folder, slider, color) non include un campo di testo
 * MASCHERATO — non esiste un `type: 'password'`. E l'implementazione è tutto-o-niente:
 * se `getSettingDefinitions()` torna un array non vuoto, Obsidian 1.13+ SALTA `display()`
 * del tutto (vedi il commento su `SettingTab.display` in obsidian.d.ts) e non lo richiama
 * più — quindi un elenco parziale (tutto tranne l'API key) farebbe SPARIRE il campo della
 * chiave dall'interfaccia su quelle versioni, non limitarsi a mostrarla in chiaro.
 * L'unica alternativa completa è dichiarare l'API key come `type: 'text'`: il suo valore
 * diventerebbe visibile in chiaro nel pannello impostazioni (oggi è `input type="password"`
 * in `display()`, poco sotto) e indicizzato per la ricerca delle impostazioni. Un
 * cambiamento di sicurezza/UX reale, non solo estetico — fuori dal perimetro di una pulizia
 * lint. `minAppVersion` resta 1.4.0, quindi `display()` (sotto) è comunque richiesto ed è
 * la sola via di rendering per l'utente, su ogni versione di Obsidian.
 *
 * Conseguenza accettata: il linter dello store segnala questa scelta (e i due
 * richiami a `display()` qui sotto, deprecato dalla stessa API dichiarativa) come
 * avvisi — non silenziati con un `eslint-disable`, che la config del team di
 * revisione blocca comunque per queste regole (`eslint-comments/no-restricted-disable`
 * copre sia `obsidianmd/*` sia `@typescript-eslint/no-deprecated`).
 */
class CBSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: CloudBrainSync) { super(app, plugin); }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName("CloudBrain endpoint").addText((t) =>
      t.setValue(this.plugin.settings.endpoint).onChange(async (v) => {
        this.plugin.settings.endpoint = v; await this.plugin.saveSettings(); this.plugin.rebuildApi();
      }));
    new Setting(containerEl).setName("API key").addText((t) => {
      t.inputEl.type = "password";
      t.setValue(this.plugin.settings.apiKey).onChange(async (v) => {
        this.plugin.settings.apiKey = v; await this.plugin.saveSettings(); this.plugin.rebuildApi();
      });
    });
    new Setting(containerEl)
      .setName("Ignora (glob, separati da virgola)")
      .setDesc("Match per segmento del path: es. «venv» esclude ogni cartella venv, anche annidata. «*.dist-info» esclude per suffisso.")
      .addText((t) =>
        t.setValue(this.plugin.settings.ignore).onChange(async (v) => {
          this.plugin.settings.ignore = v; await this.plugin.saveSettings();
        }));
    new Setting(containerEl).setName("Documenti (PDF, immagini, Office)").setHeading();
    new Setting(containerEl)
      .setName("Includi documenti")
      .setDesc("Spinge a CloudBrain i documenti soltanto delle cartelle scelte qui sotto. Il server scarta i file che sembrano credenziali.")
      .addToggle((tg) => tg.setValue(this.plugin.settings.documenti).onChange(async (v) => {
        this.plugin.settings.documenti = v; await this.plugin.saveSettings();
      }));
    for (const c of this.plugin.settings.cartelleDocumenti) {
      new Setting(containerEl).setName(c).addButton((b) =>
        b.setButtonText("Rimuovi").onClick(async () => {
          await this.plugin.alternaCartella(c);
          // `display()` è deprecato da Obsidian 1.13 in favore di `update()` +
          // `getSettingDefinitions()` — non implementato qui (vedi il commento sulla
          // classe). Finché non lo è, `display()` resta l'unico modo di ridisegnare
          // il tab dopo una modifica, su TUTTE le versioni supportate (min. 1.4.0).
          this.display();
        }));
    }
    new Setting(containerEl)
      .setName(this.plugin.settings.cartelleDocumenti.length ? "Altra cartella" : "Nessuna cartella scelta")
      .setDesc("Anche dal menu col tasto destro su una cartella: «Includi documenti in CloudBrain».")
      .addButton((b) => b.setButtonText("Aggiungi cartella").onClick(() =>
        new SceltaCartella(this.app, async (f) => {
          if (!this.plugin.settings.cartelleDocumenti.includes(f.path)) await this.plugin.alternaCartella(f.path);
          this.display();
        }).open()));
    new Setting(containerEl)
      .setName("Anche su mobile")
      .setDesc("Sul telefono i documenti partono solo con questo acceso: file fino a 25 MB sulla rete dati.")
      .addToggle((tg) => tg.setValue(this.plugin.settings.documentiMobile).onChange(async (v) => {
        this.plugin.settings.documentiMobile = v; await this.plugin.saveSettings();
      }));
    new Setting(containerEl).addButton((b) =>
      b.setButtonText("Sincronizza tutto adesso").setCta().onClick(() => this.plugin.fullSync()));
  }
}
