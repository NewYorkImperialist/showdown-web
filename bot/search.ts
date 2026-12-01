// search.search_policy / choose_action with SearchConfig(samples=4, ms=100, weight=1.0): search
// only. Each guess of the opponent's hidden info is one engine state; MCTS visit shares are averaged
// and the most visited legal option is played. If search fails, a random legal option is played.

import type { Battle } from "./battle.ts";
import { ACTION_SPACE, actionMask, actionToChoice, legalOptions } from "./options.ts";
import { battleToState, type JState, randomSampler, type Sampler } from "./state.ts";
import { mathRng, type Rng } from "./util.ts";

/** What web/engine/engine.mjs's loadEngine returns (the part used here). */
export interface Engine {
  mcts(state: JState, durationMs: number, iterations?: number): {
    s1: { move_choice: string; visits: number }[];
    iteration_count: number;
  };
}

export interface SearchConfig {
  samples: number;
  ms: number;
}
export const DEFAULT_CONFIG: SearchConfig = { samples: 4, ms: 100 };

/** One sampled engine state per guess (run these in parallel workers if wanted). */
export function searchStates(battle: Battle, samples: number, rng: Rng = mathRng, sampler: Sampler = randomSampler): JState[] {
  return Array.from({ length: samples }, () => battleToState(battle, sampler, rng));
}

/** Adds one MCTS result into the running totals (option name -> summed visit share). */
export function addResult(totals: Map<string, number>, result: ReturnType<Engine["mcts"]>): void {
  const total = result.s1.reduce((a, o) => a + o.visits, 0);
  if (total <= 0) return;
  for (const o of result.s1) totals.set(o.move_choice, (totals.get(o.move_choice) ?? 0) + o.visits / total);
}

/** search.search_policy: normalized visit shares per engine option name. */
export function searchPolicy(engine: Engine, battle: Battle, cfg: SearchConfig = DEFAULT_CONFIG, rng: Rng = mathRng): Map<string, number> {
  const totals = new Map<string, number>();
  for (const state of searchStates(battle, cfg.samples, rng)) addResult(totals, engine.mcts(state, cfg.ms));
  const norm = [...totals.values()].reduce((a, b) => a + b, 0) || 1;
  return new Map([...totals].map(([k, v]) => [k, v / norm]));
}

function randomLegal(battle: Battle, rng: Rng): string | null {
  const mask = actionMask(battle);
  const choices = mask.map((ok, a) => (ok ? actionToChoice(battle, a) : null)).filter((c): c is string => c != null);
  return choices.length ? choices[Math.floor(rng.random() * choices.length)] : null;
}

/** Picks the action from searched visit shares, as choose_action does with weight = 1. */
export function pickFromPolicy(battle: Battle, policy: Map<string, number>, rng: Rng = mathRng): string | null {
  const options = legalOptions(battle);
  const target = new Array<number>(ACTION_SPACE).fill(0);
  for (const [name, share] of policy) {
    const idx = options.get(name);
    if (idx != null) target[idx] += share;
  }
  let best = 0;
  for (let i = 1; i < ACTION_SPACE; i++) if (target[i] > target[best]) best = i; // np.argmax
  return actionToChoice(battle, best) ?? randomLegal(battle, rng);
}

/**
 * The bot's move for the current request: a Showdown choice string ("move 1", "move 2 terastallize",
 * "switch 3"), or null when no decision is needed (wait request / nothing legal).
 */
export function chooseAction(engine: Engine, battle: Battle, cfg: SearchConfig = DEFAULT_CONFIG, rng: Rng = mathRng): string | null {
  if (battle.wait) return null;
  const options = legalOptions(battle);
  if (options.size === 0) return randomLegal(battle, rng);
  if (options.size === 1) return actionToChoice(battle, [...options.values()][0]);
  try {
    return pickFromPolicy(battle, searchPolicy(engine, battle, cfg, rng), rng);
  } catch {
    return randomLegal(battle, rng);
  }
}
