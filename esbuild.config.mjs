import esbuild from "esbuild";

const prod = process.argv.includes("production");
const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron"],
  format: "cjs",
  target: "es2020",
  outfile: "main.js",
  sourcemap: prod ? false : "inline",
  minify: prod,
});
if (prod) {
  await ctx.rebuild();
  process.exit(0);
} else {
  await ctx.watch();
}
