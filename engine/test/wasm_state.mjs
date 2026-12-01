import { readFileSync } from "node:fs";
import { loadEngine } from "../engine.mjs";
const engine = await loadEngine(readFileSync(new URL("../target/wasm32-unknown-unknown/release/poke_engine_wasm.wasm", import.meta.url)));
const state = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (process.argv[3] === "mcts") {
  const r = engine.mcts(state, Number(process.argv[4] || 100));
  console.log(JSON.stringify({ iterations: r.iteration_count, s1: r.s1.map(o => [o.move_choice, o.visits]) }));
} else {
  console.log(engine.stateString(state));
}
