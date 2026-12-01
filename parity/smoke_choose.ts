// Smoke test of the real bot path: random set sampler (incl. unseen-slot guesses) + engine MCTS +
// choice string, on every recorded decision.   cd web && npx tsx parity/smoke_choose.ts [file] [ms]
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { loadEngine } from "../engine/engine.mjs";
import { Battle } from "../bot/battle.ts";
import { legalOptions } from "../bot/options.ts";
import { chooseAction, searchStates } from "../bot/search.ts";
import { SeededRng } from "../bot/util.ts";

const file = process.argv[2] ?? new URL("data/py_decisions.jsonl", import.meta.url).pathname;
const ms = Number(process.argv[3] ?? 5);
const engine = await loadEngine(readFileSync(new URL("../engine/target/wasm32-unknown-unknown/release/poke_engine_wasm.wasm", import.meta.url)));
const rng = new SeededRng(1);
let n = 0, engineErrors = 0, bad = 0;
const kinds: Record<string, number> = {};
const raw = readFileSync(file);
for (const text of (file.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8").trim().split("\n")) {
  const row = JSON.parse(text);
  const player = row.lines.find((l: string) => l.startsWith(`|player|${row.role}|`));
  const battle = new Battle(player.split("|")[3]);
  for (const l of row.lines) battle.feedLine(l);
  n++;
  // every sampled state must be accepted by the engine
  for (const s of searchStates(battle, 4, rng)) {
    try { engine.mcts(s, 1, 20); } catch (e) { engineErrors++; if (engineErrors < 10) console.log(`engine: ${(e as Error).message}`); }
  }
  const choice = chooseAction(engine, battle, { samples: 4, ms }, rng);
  const m = /^(move \d( terastallize)?|switch \d)$/.exec(choice ?? "");
  if (!m) { bad++; console.log(`bad choice ${choice} at ${row.battle} turn ${row.turn}; legal ${[...legalOptions(battle).keys()]}`); }
  else kinds[choice!.replace(/\d/, "N")] = (kinds[choice!.replace(/\d/, "N")] ?? 0) + 1;
}
console.log(`${n} decisions, ${engineErrors} engine errors, ${bad} unexpected choices`, kinds);
