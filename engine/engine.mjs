// Loader for poke_engine_wasm (see src/lib.rs for the ABI). Works in browsers, workers and Node.
//
//   const engine = await loadEngine(wasmBytesOrResponse);
//   const result = engine.mcts(stateObject, 100);   // { s1: [{move_choice, visits, ...}], ... }

const enc = new TextEncoder();
const dec = new TextDecoder();

function randomFill(bytes) {
  // getRandomValues takes at most 65536 bytes per call.
  for (let i = 0; i < bytes.length; i += 65536) {
    globalThis.crypto.getRandomValues(bytes.subarray(i, Math.min(bytes.length, i + 65536)));
  }
}

export async function loadEngine(source) {
  let instance;
  const imports = {
    env: {
      pe_now_ms: () => performance.now(),
      pe_random_fill: (ptr, len) => randomFill(new Uint8Array(instance.exports.memory.buffer, ptr, len)),
    },
  };
  if (source instanceof Response || (typeof source?.then === "function")) {
    ({ instance } = await WebAssembly.instantiateStreaming(source, imports));
  } else {
    ({ instance } = await WebAssembly.instantiate(source, imports));
  }
  const x = instance.exports;

  function call(fn, obj, ...args) {
    const input = enc.encode(typeof obj === "string" ? obj : JSON.stringify(obj));
    const inPtr = x.pe_alloc(input.length);
    new Uint8Array(x.memory.buffer, inPtr, input.length).set(input);
    let outPtr;
    try {
      outPtr = x[fn](inPtr, input.length, ...args);
    } finally {
      x.pe_free(inPtr, input.length);
    }
    const len = new DataView(x.memory.buffer).getUint32(outPtr, true);
    const text = dec.decode(new Uint8Array(x.memory.buffer, outPtr + 4, len));
    x.pe_free(outPtr, 4 + len);
    const out = JSON.parse(text);
    if (!out.ok) throw new Error(`poke-engine: ${out.error}`);
    return out;
  }

  return {
    /** MCTS for `durationMs` (or exactly `iterations` if > 0). */
    mcts: (state, durationMs = 100, iterations = 0) => call("pe_mcts", state, durationMs, iterations),
    /** The engine's own serialization of the state, for parity checks against Python. */
    stateString: (state) => call("pe_state_string", state).state,
  };
}
