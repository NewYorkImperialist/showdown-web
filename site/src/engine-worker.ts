/**
 * One poke-engine (WebAssembly) per worker. The bot sends one sampled state per guess; several of
 * these workers search the guesses in parallel (wasm here is single-threaded, and static hosting
 * can't send the headers that multi-threaded wasm needs).
 *
 *   in:  { id, state, ms }      out: { id, result } | { id, error }
 */
import { loadEngine } from "../../engine/engine.mjs";

const scriptBase = (self as any).location?.href ?? "";
const ready = fetch(new URL("poke_engine_wasm.wasm", scriptBase)).then((r) => loadEngine(r));

(globalThis as any).onmessage = async (e: MessageEvent) => {
  const { id, state, ms } = e.data as { id: number; state: unknown; ms: number };
  try {
    const engine = await ready;
    postMessage({ id, result: engine.mcts(state, ms) });
  } catch (err) {
    postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
