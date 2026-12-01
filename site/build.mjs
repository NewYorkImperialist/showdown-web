// Assemble the static site in web/dist from the built Showdown client (web/client-src) and our files.
//
//   cd web/client-src && node build full --no-update     (once, and after updating the client)
//   cd web && node site/build.mjs
//
// What we change in Showdown's client (AGPL-3.0; these changes are published with this repo):
// 1. index.html: scripts and styles load from this site; the SockJS library is replaced by
//    js/local/sockjs-local.js (the in-browser server); a few external-only scripts are dropped.
// 2. config/config.js: the default server points at the in-browser server.
// 3. js/oldclient/storage.js: treat this site as the client's home origin, so settings and teams
//    are kept in this site's localStorage instead of a frame from play.pokemonshowdown.com.
// Sprites, sounds and backgrounds still load from play.pokemonshowdown.com, as on any server.

import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

const WEB = path.resolve(import.meta.dirname, "..");
const CLIENT = path.join(WEB, "client-src", "play.pokemonshowdown.com");
const OUT = path.join(WEB, "dist");

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const copy = (from, to = from) => fs.cpSync(path.join(CLIENT, from), path.join(OUT, to), { recursive: true });
for (const dir of ["js", "style", "data", "fx"]) copy(dir);
for (const f of ["favicon.ico", "favicon-16.png", "favicon-32.png", "favicon-256.png", "manifest.json"]) {
  if (fs.existsSync(path.join(CLIENT, f))) copy(f);
}
// Source maps aren't needed on the site.
for (const file of fs.readdirSync(OUT, { recursive: true })) {
  if (String(file).endsWith(".map")) fs.rmSync(path.join(OUT, String(file)));
}

// 3. storage.js: home origin = this site.
const storagePath = path.join(OUT, "js/oldclient/storage.js");
const storage = fs.readFileSync(storagePath, "utf8");
const patched = storage.replace(
  "Storage.origin = 'https://' + Config.routes.client;",
  "Storage.origin = location.protocol + '//' + location.hostname; // showdown-rl: local site",
);
if (patched === storage) throw new Error("storage.js patch did not apply; check the client version");
fs.writeFileSync(storagePath, patched);

// 2. config.js: the built client config (routes, version) plus our server.
fs.mkdirSync(path.join(OUT, "config"), { recursive: true });
const baseConfig = fs.readFileSync(path.join(WEB, "client-src", "config", "config.js"), "utf8");
fs.writeFileSync(path.join(OUT, "config", "config.js"), baseConfig + `
/*** showdown-rl ***/
Config.defaultserver = {
	id: 'showdownrl',
	host: 'in-browser.invalid',
	port: 443,
	httpport: 443,
	altport: 443,
	registered: false
};
Config.server = Config.defaultserver;
`);
fs.writeFileSync(path.join(OUT, "config", "colors.json"), "{}");
fs.writeFileSync(path.join(OUT, "config", "coil.json"), "{}");

// 1. index.html from the client's built old-client page.
let html = fs.readFileSync(path.join(CLIENT, "caches", "index-old.html"), "utf8");
html = html.replace(/(src|href)="\/\/play\.pokemonshowdown\.com\/(js|style|data|config)\//g, '$1="/$2/');
html = html.replace(/<script src="\/js\/lib\/sockjs-[^"]+"><\/script>/, '<script src="/js/local/sockjs-local.js"></script>');
html = html.replace(/<script src="\/js\/oldclient\/clean-cookies\.php"[^>]*><\/script>\n?/, "");
// pokedex-mini.js isn't produced without the sprite folder; use the official copy.
html = html.replace('src="/data/pokedex-mini.js', 'src="https://play.pokemonshowdown.com/data/pokedex-mini.js');
html = html.replace(/<title>[^<]*<\/title>/, "<title>Showdown vs. showdown-rl</title>");
// Hide main-menu buttons that need a real server (ladder, tournaments, other users).
html = html.replace(/(<title>[^<]*<\/title>)/, `$1
<style>
button.mainmenu3[value="ladder"], button.mainmenu4[value="/smogtours"], button.mainmenu4[value="battles"],
button.mainmenu5[name="finduser"], button.mainmenu6[value="/friends"] { display: none; }
</style>`);
if (!html.includes("/js/local/sockjs-local.js")) throw new Error("SockJS script not found in index-old.html");
fs.writeFileSync(path.join(OUT, "index.html"), html);

// @pkmn/sim bundles every generation's rules and the learnset tables (used only to validate
// custom teams). Gen 9 Random Battles need neither, so they're replaced by empty modules.
// site/test/smoke.mjs plays many battles against the result to check nothing needed them.
const SIM_STUB = /^\.\.\/data\/(mods\/gen[1-8][a-z]*(\/(index|learnsets|legality))?|learnsets|legality)(\.m?js)?$/;
const stubUnusedSimData = {
  name: "stub-unused-sim-data",
  setup(build) {
    build.onResolve({ filter: SIM_STUB }, (args) =>
      /@pkmn[\\/]sim[\\/]/.test(args.importer) ? { path: args.path, namespace: "sim-stub" } : undefined);
    build.onLoad({ filter: /.*/, namespace: "sim-stub" }, () => ({
      contents: "export const Learnsets = {}; export const Legality = {};",
      loader: "js",
    }));
  },
};

// Our scripts.
await esbuild.build({
  plugins: [stubUnusedSimData],
  entryPoints: {
    "sockjs-local": path.join(WEB, "site/src/sockjs-local.ts"),
    "server-worker": path.join(WEB, "site/src/server-worker.ts"),
    "engine-worker": path.join(WEB, "site/src/engine-worker.ts"),
  },
  outdir: path.join(OUT, "js/local"),
  bundle: true,
  format: "iife",
  target: "es2020",
  minify: true,
  define: { global: "globalThis" }, // @pkmn/sim uses Node's `global` in a few rules
  sourcemap: false,
  logLevel: "warning",
});

fs.copyFileSync(
  path.join(WEB, "engine/target/wasm32-unknown-unknown/release/poke_engine_wasm.wasm"),
  path.join(OUT, "js/local/poke_engine_wasm.wasm"),
);

const size = (p) => (fs.statSync(path.join(OUT, p)).size / 1024).toFixed(0) + " KB";
console.log(`built ${OUT}: ` + ["server-worker.js", "engine-worker.js", "sockjs-local.js", "poke_engine_wasm.wasm"]
  .map((f) => `${f} ${size("js/local/" + f)}`).join(", "));
