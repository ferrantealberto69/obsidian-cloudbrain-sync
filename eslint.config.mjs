// Configurazione ESLint per la revisione automatica dello store Obsidian.
// `eslint-plugin-obsidianmd` è il pacchetto ufficiale con le regole del team di
// revisione: la config `recommended` include già ESLint core e typescript-eslint
// type-checked. `src` soltanto: i test (`*.test.ts`) e il doppio in `test/doppi`
// restano fuori — sono codice di prova, non il plugin che lo store esamina, e i
// doppi in particolare usano `any` di proposito per imitare l'API di Obsidian.
import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
// Liste di default della regola `ui/sentence-case`: non sono riesportate dal pacchetto,
// quindi si leggono dal file interno. Passare `brands`/`acronyms` alla regola SOSTITUISCE
// l'elenco predefinito (non lo estende): senza ripartire da qui, "CloudBrain" e "Office"
// perderebbero anche le protezioni che già hanno di default (es. "Obsidian", "API").
import { DEFAULT_BRANDS } from "eslint-plugin-obsidianmd/dist/lib/rules/ui/brands.js";
import { DEFAULT_ACRONYMS } from "eslint-plugin-obsidianmd/dist/lib/rules/ui/acronyms.js";

export default defineConfig([
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.*"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "obsidianmd/ui/sentence-case": ["warn", {
        enforceCamelCaseLower: true,
        brands: [...DEFAULT_BRANDS, "CloudBrain", "Office"],
        acronyms: [...DEFAULT_ACRONYMS, "MB"],
      }],
    },
  },
  {
    ignores: ["**/*.test.ts", "test/**", "main.js", "esbuild.config.mjs"],
  },
]);
