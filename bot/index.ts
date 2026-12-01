// TypeScript port of the showdown-rl search bot (stats-mode set guesses, search only).
//
//   const battle = new Battle(username);
//   for (const line of protocolLines) {            // everything the player receives, in order
//     if (battle.feedLine(line) && !battle.wait) {  // a request line: time to decide
//       const choice = chooseAction(engine, battle); // "move 2", "move 1 terastallize", "switch 3"
//     }
//   }
export { Battle } from "./battle.ts";
export { Pokemon } from "./pokemon.ts";
export { actionMask, actionToChoice, legalOptions } from "./options.ts";
export { battleToState, detSampler, randomSampler, type JState, type Sampler } from "./state.ts";
export { addResult, chooseAction, DEFAULT_CONFIG, pickFromPolicy, searchPolicy, searchStates, type Engine, type SearchConfig } from "./search.ts";
export { SeededRng, mathRng, type Rng } from "./util.ts";
