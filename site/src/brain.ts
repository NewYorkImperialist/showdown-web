/**
 * The bot's side of a battle. The server worker feeds it every protocol line the bot's player
 * receives, in order (the simulator, like a real server, sends each turn's events before the
 * |request| that follows them), and asks it for a choice after a request that needs one.
 *
 * SearchBrain is showdown-rl's best configuration ported from Python (web/bot, verified
 * byte-for-byte against the Python bot): opponent sets guessed from random-battle stats, 4 guesses,
 * each searched with poke-engine's MCTS, most-visited legal option played. The guesses run in
 * parallel engine workers.
 */
import { Battle, addResult, legalOptions, actionToChoice, pickFromPolicy, searchStates } from "../../bot/index.ts";

export interface Brain {
  /** Feed one protocol line; true when it was a request that needs a decision. */
  feed(line: string): boolean;
  /** The choice for the latest request: "move 2", "move 1 terastallize", "switch 3", ... */
  choose(): Promise<string>;
}

export const SEARCH = {
  samples: 4,
  // The Python bot searched 100 ms per guess on 2 native threads; wasm on one thread runs at
  // about 56% of one native thread, so ~350 ms gives each guess a similar number of iterations.
  ms: 350,
};

// ---- engine worker pool ----------------------------------------------------------------------

type MctsResult = { s1: { move_choice: string; visits: number }[]; iteration_count: number };

class EnginePool {
  private workers: Worker[] = [];
  private next = 0;
  private pending = new Map<number, { resolve: (r: MctsResult) => void; reject: (e: Error) => void }>();
  private ids = 0;

  constructor(size: number, base: string) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL("engine-worker.js", base));
      w.onmessage = (e: MessageEvent) => {
        const { id, result, error } = e.data;
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        if (error) p.reject(new Error(error));
        else p.resolve(result);
      };
      this.workers.push(w);
    }
  }

  mcts(state: unknown, ms: number): Promise<MctsResult> {
    const id = this.ids++;
    const worker = this.workers[this.next++ % this.workers.length];
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, state, ms });
    });
  }
}

let pool: EnginePool | null = null;
function getPool(): EnginePool {
  if (!pool) {
    const cores = (navigator as any).hardwareConcurrency || 4;
    const size = Math.max(1, Math.min(SEARCH.samples, cores - 1));
    pool = new EnginePool(size, (self as any).location.href);
  }
  return pool;
}

// ---- the search brain --------------------------------------------------------------------------

export class SearchBrain implements Brain {
  private battle: Battle;

  constructor(username: string) {
    this.battle = new Battle(username);
  }

  feed(line: string): boolean {
    return this.battle.feedLine(line) && !this.battle.wait;
  }

  async choose(): Promise<string> {
    const battle = this.battle;
    const options = legalOptions(battle);
    if (options.size === 1) return actionToChoice(battle, [...options.values()][0]) ?? "default";
    if (options.size === 0) return "default";
    try {
      const states = searchStates(battle, SEARCH.samples);
      const results = await Promise.all(states.map((s) => getPool().mcts(s, SEARCH.ms)));
      const totals = new Map<string, number>();
      for (const r of results) addResult(totals, r);
      const norm = [...totals.values()].reduce((a, b) => a + b, 0) || 1;
      const policy = new Map([...totals].map(([k, v]) => [k, v / norm]));
      return pickFromPolicy(battle, policy) ?? "default";
    } catch (err) {
      console.warn("search failed, letting the simulator choose:", err);
      return "default";
    }
  }
}

export function createBrain(username: string): Brain {
  return new SearchBrain(username);
}
