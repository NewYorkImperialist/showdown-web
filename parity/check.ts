// Parity check: replays each decision recorded by dump_python.py through the TypeScript bot and
// compares the poke-engine state (byte-exact State.to_string()) and the legal option names.
//   cd web && npx tsx parity/check.ts [parity/data/py_decisions.jsonl ...] [--verbose]   (.jsonl or .jsonl.gz)
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { loadEngine } from "../engine/engine.mjs";
import { Battle } from "../bot/battle.ts";
import { legalOptions } from "../bot/options.ts";
import { battleToState, detSampler } from "../bot/state.ts";
import { SeededRng } from "../bot/util.ts";

const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const files = args.filter((a) => !a.startsWith("--"));
if (!files.length) files.push(new URL("data/py_decisions.jsonl", import.meta.url).pathname);

const wasm = readFileSync(new URL("../engine/target/wasm32-unknown-unknown/release/poke_engine_wasm.wasm", import.meta.url));
const engine = await loadEngine(wasm);

// ---- field names for State.to_string() (poke-engine src/state.rs serialize) ------------------
const MON_FIELDS = ["id", "level", "type1", "type2", "base_type1", "base_type2", "hp", "maxhp", "ability", "base_ability",
  "item", "nature", "evs", "attack", "defense", "special_attack", "special_defense", "speed", "status", "rest_turns",
  "sleep_turns", "weight_kg", "move0", "move1", "move2", "move3", "mega_evolved", "terastallized", "tera_type"];
const SIDE_FIELDS = ["active_index", "side_conditions", "volatile_statuses", "volatile_durations", "substitute_health",
  "attack_boost", "defense_boost", "special_attack_boost", "special_defense_boost", "speed_boost", "accuracy_boost",
  "evasion_boost", "wish0", "wish1", "future_sight0", "future_sight1", "force_switch", "switch_out_saved_move",
  "baton_passing", "shed_tailing", "force_trapped", "last_used_move", "slow_uturn_move"];
const STATE_FIELDS = ["weather", "terrain", "trick_room", "team_preview"];

/** Field-level differences: [category, "path: ours vs python"] */
function diffStates(ours: string, py: string): [string, string][] {
  const out: [string, string][] = [];
  const a = ours.split("/"), b = py.split("/");
  for (let s = 0; s < 2; s++) {
    const side = s === 0 ? "s1" : "s2";
    const sa = a[s].split("="), sb = b[s].split("=");
    for (let i = 0; i < 6; i++) {
      const pa = sa[i].split(","), pb = sb[i].split(",");
      for (let f = 0; f < MON_FIELDS.length; f++) {
        if (pa[f] !== pb[f]) {
          const field = MON_FIELDS[f].startsWith("move") ? "moves" : MON_FIELDS[f];
          out.push([`${side}.mon.${field}`, `${side}.mon${i}(${pb[0]}).${MON_FIELDS[f]}: ${pa[f]} vs ${pb[f]}`]);
        }
      }
    }
    for (let f = 0; f < SIDE_FIELDS.length; f++) {
      if (sa[6 + f] !== sb[6 + f]) out.push([`${side}.${SIDE_FIELDS[f]}`, `${side}.${SIDE_FIELDS[f]}: ${sa[6 + f]} vs ${sb[6 + f]}`]);
    }
  }
  for (let f = 0; f < STATE_FIELDS.length; f++) {
    if (a[2 + f] !== b[2 + f]) out.push([STATE_FIELDS[f], `${STATE_FIELDS[f]}: ${a[2 + f]} vs ${b[2 + f]}`]);
  }
  return out;
}

interface Row {
  battle: string; role: string; turn: number; lines: string[]; state: string; options: Record<string, number>;
}

let total = 0, statePass = 0, optionPass = 0, bothPass = 0;
const categories = new Map<string, { count: number; examples: string[] }>();
const note = (cat: string, example: string) => {
  const c = categories.get(cat) ?? { count: 0, examples: [] };
  c.count++;
  if (c.examples.length < 4) c.examples.push(example);
  categories.set(cat, c);
};
const parseErrors: string[] = [];

for (const file of files) {
  const raw = readFileSync(file);
  for (const text of (file.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8").split("\n")) {
    if (!text.trim()) continue;
    const row: Row = JSON.parse(text);
    total++;
    const where = `${row.battle} ${row.role} turn ${row.turn}`;
    const player = row.lines.find((l) => l.startsWith(`|player|${row.role}|`));
    const username = player ? player.split("|")[3] : "";
    const battle = new Battle(username);
    for (const line of row.lines) battle.feedLine(line);
    for (const e of battle.errors) if (parseErrors.length < 20) parseErrors.push(`${where}: ${e}`);

    let ours: string;
    try {
      ours = engine.stateString(battleToState(battle, detSampler, new SeededRng(0)));
    } catch (e) {
      note("conversion error", `${where}: ${(e as Error).message}`);
      continue;
    }
    const stateOk = ours === row.state;
    if (stateOk) statePass++;
    else {
      const diffs = diffStates(ours, row.state);
      const cats = new Set(diffs.map(([c]) => c));
      for (const c of cats) note(c, `${where}: ${diffs.filter(([d]) => d === c).map(([, t]) => t).join("; ")}`);
      if (verbose) console.log(`STATE ${where}\n  ${diffs.map(([, t]) => t).join("\n  ")}`);
    }

    const opts = legalOptions(battle);
    const ourOpts = JSON.stringify([...opts].sort());
    const pyOpts = JSON.stringify(Object.entries(row.options).sort());
    const optOk = ourOpts === pyOpts;
    if (optOk) optionPass++;
    else note("legal options", `${where}: ${ourOpts} vs ${pyOpts}`);
    if (stateOk && optOk) bothPass++;
  }
}

const pct = (n: number) => `${((100 * n) / Math.max(total, 1)).toFixed(1)}%`;
console.log(`decisions: ${total}`);
console.log(`state byte-identical: ${statePass}/${total} (${pct(statePass)})`);
console.log(`legal options identical: ${optionPass}/${total} (${pct(optionPass)})`);
console.log(`both: ${bothPass}/${total} (${pct(bothPass)})`);
if (categories.size) {
  console.log("\nmismatch categories (decisions affected):");
  for (const [cat, { count, examples }] of [...categories].sort((x, y) => y[1].count - x[1].count)) {
    console.log(`  ${cat}: ${count}`);
    for (const e of examples) console.log(`    - ${e.length > 400 ? e.slice(0, 400) + "..." : e}`);
  }
}
if (parseErrors.length) {
  console.log("\nlines poke-env would have rejected / that threw while parsing:");
  for (const e of parseErrors) console.log(`  ${e.slice(0, 300)}`);
}
