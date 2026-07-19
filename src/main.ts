import { App, Plugin, PluginSettingTab, Setting, TFile, Notice } from "obsidian";
import { CloudBrainAPI } from "./api";
import { sha256Hex, computeDelta, chunk } from "./client";

interface Settings {
  endpoint: string;
  apiKey: string;
  ignore: string;                 // glob separati da virgola
  state: Record<string, string>;  // path -> hash (persistito)
}

const DEFAULTS: Settings = {
  endpoint: "https://cloudbrain.it",
  apiKey: "",
  ignore: ".obsidian/,.trash/,Templates/",
  state: {},
};

export default class CloudBrainSync extends Plugin {
  settings!: Settings;
  private api!: CloudBrainAPI;
  private timers = new Map<string, number>();

  async onload() {
    await this.loadSettings();
    this.rebuildApi();
    this.addSettingTab(new CBSettingTab(this.app, this));
    this.addCommand({
      id: "cloudbrain-full-sync",
      name: "CloudBrain: Sincronizza tutto adesso",
      callback: () => this.fullSync(),
    });

    // Eventi incrementali (dopo il layout, per evitare un burst all'avvio).
    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on("create", (f) => this.onChange(f)));
      this.registerEvent(this.app.vault.on("modify", (f) => this.onChangeDebounced(f)));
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

  private ignoredGlobs(): string[] {
    return this.settings.ignore.split(",").map((s) => s.trim()).filter(Boolean);
  }

  private isIgnored(path: string): boolean {
    return this.ignoredGlobs().some((g) => path.startsWith(g));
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
      // 2) delta vs server
      const { known } = await this.api.init();
      const delta = computeDelta(local, known);
      // 3) upsert batch
      for (const group of chunk(delta.upsert, 40)) {
        const notes = await Promise.all(group.map(async (path) => {
          const f = this.app.vault.getAbstractFileByPath(path) as TFile;
          const content = await this.app.vault.read(f);
          return { path, content, hash: local[path] };
        }));
        await this.api.upsert(notes);
      }
      // 4) delete dei file spariti localmente
      if (delta.delete.length) await this.api.delete(delta.delete);
      // 5) stato locale = hash locali
      this.settings.state = local;
      await this.saveSettings();
      const st = await this.api.status();
      new Notice(`CloudBrain: ${st.notesIndexed} note indicizzate`);
    } catch (e: any) {
      new Notice(`CloudBrain: errore ${e.message}`);
    }
  }

  private async onChange(f: any) {
    if (!(f instanceof TFile) || f.extension !== "md" || this.isIgnored(f.path)) return;
    try {
      const content = await this.app.vault.read(f);
      const hash = await sha256Hex(content);
      if (this.settings.state[f.path] === hash) return; // invariato
      await this.api.upsert([{ path: f.path, content, hash }]);
      this.settings.state[f.path] = hash;
      await this.saveSettings();
    } catch (e: any) { new Notice(`CloudBrain: ${e.message}`); }
  }

  private onChangeDebounced(f: any) {
    if (!(f instanceof TFile)) return;
    const prev = this.timers.get(f.path);
    if (prev) window.clearTimeout(prev);
    this.timers.set(f.path, window.setTimeout(() => { this.timers.delete(f.path); this.onChange(f); }, 1500));
  }

  private async onDelete(path: string) {
    if (this.isIgnored(path) || !path.endsWith(".md")) return;
    try {
      await this.api.delete([path]);
      delete this.settings.state[path];
      await this.saveSettings();
    } catch (e: any) { new Notice(`CloudBrain: ${e.message}`); }
  }

  private async onRename(f: any, oldPath: string) {
    // rename ≡ delete(old) + upsert(new)
    await this.onDelete(oldPath);
    if (f instanceof TFile) await this.onChange(f);
  }

  async loadSettings() { this.settings = Object.assign({}, DEFAULTS, await this.loadData()); }
  async saveSettings() { await this.saveData(this.settings); }
}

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
    new Setting(containerEl).setName("Ignora (glob, separati da virgola)").addText((t) =>
      t.setValue(this.plugin.settings.ignore).onChange(async (v) => {
        this.plugin.settings.ignore = v; await this.plugin.saveSettings();
      }));
    new Setting(containerEl).setName("Includi allegati").setDesc("Non supportato in v1")
      .addToggle((tg) => tg.setValue(false).setDisabled(true));
    new Setting(containerEl).addButton((b) =>
      b.setButtonText("Sincronizza tutto adesso").setCta().onClick(() => this.plugin.fullSync()));
  }
}
