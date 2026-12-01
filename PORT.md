# Browser port: plan and status

Goal: showdown.jaydenlin.net, where visitors play the real Pokémon Showdown client against the
showdown-rl search bot, with **everything running in the visitor's browser** (no game server).
Static hosting only.

## Architecture

```
visitor's browser tab
├─ Showdown client (our build of smogon/pokemon-showdown-client, AGPL: publish our changes)
│    └─ its server connection replaced by an in-page stand-in ("fake server")
├─ fake server (Web Worker): rooms/login/challenge messages + @pkmn/sim BattleStream
│    └─ random teams from @pkmn/randoms (gen9randombattle)
└─ bot (Web Worker pool): @pkmn/client battle tracking → TS port of search.py → poke-engine (wasm)
```

## Which bot

The strongest config measured (ROADMAP.md, runs/search): **search only** (`SearchConfig.weight = 1.0`),
opponent sets guessed from role **stats** (`SHOWDOWN_RL_SETS=stats`), 4 guesses × 100 ms MCTS with
2 threads. 42/100 vs Foul Play. The network is not consulted for the move (only as a fallback), so the
first port needs no network. Later option: v5big network (`checkpoints/best.zip`, 91% vs heuristic)
via ONNX as an "easy" opponent.

In stats mode only these parts of inference.py change the state: deduced items (Heavy-Duty Boots from
Stealth Rock damage or its absence, Choice Scarf from move order, weather rocks). "not" sets and the
reverse damage checks only matter in "gen" mode, so they are not ported.

## Milestones

1. **poke-engine → wasm** — DONE (2026-11-30).
   - `vendor/poke-engine`: poke-engine v0.0.48 (MIT) with the MCTS clock supplied by the host on
     wasm32 (std `Instant` panics in browsers), plus the earlier optional root-priors patch.
   - `web/engine/`: cdylib with a plain C ABI (no wasm-bindgen). JSON state in, mirroring
     poke-engine-py's constructors and defaults. `engine.mjs` loads it in browsers/Node.
   - Verified: `test/py_state.py` vs `test/wasm_state.mjs` give byte-identical `State.to_string()`;
     MCTS picks match Python's. Speed ≈ 56% of native single-thread (~180k vs ~320k iterations / 200 ms).
     Plan: ~300 ms per guess, the 4 guesses in parallel workers.
   - Build: `engine/build.sh` (remaps local paths out of the binary's panic messages).
     (target wasm32-unknown-unknown is set in `.cargo/config.toml`).
2. **Parity harness** — next. Instrument the Python SearchPlayer (harness script, not the bot) to dump,
   per decision: the raw protocol lines it received, and `PEState.to_string()` built with a
   deterministic stand-in for the random set sampling. The TS port replays the same lines and must
   produce identical strings. Sampling is then checked statistically.
3. **TS port** of `search.py` (+ the stats-mode parts of `inference.py`, `encoder_v4` last-move history,
   `randbats_sets.species_key`, `encoder_v5._own_tera_type`) on `@pkmn/client`.
4. **Fake server + Showdown client build** — WORKING with a random-move placeholder bot (2026-11-30).
   - Client: `web/client-src` (shallow clone of smogon/pokemon-showdown-client, gitignored). Built with
     `node build full --no-update`, with `caches/pokemon-showdown` symlinked to `../../server/pokemon-showdown`.
     Production play.pokemonshowdown.com runs the *old* client (`js/oldclient/client.js`), so we ship that.
   - `web/site/build.mjs` → `web/dist` (static). Our only change to Showdown's code is one line in
     `storage.js` (home origin = this site); index.html swaps the SockJS library for
     `site/src/sockjs-local.ts`, which starts `site/src/server-worker.ts` in a Worker and answers the
     login server (`action.php`) in-page via a jQuery transport.
   - Server protocol copied from a real server: `web/parity/record_server.mjs` → `parity/data/server_transcript.txt`.
   - Tests: `node site/test/smoke.mjs` (full battle through the worker in Node); browser check done with
     headless Chrome against `python3 -m http.server` in `web/dist` (name → Battle! → moves, no page errors).
   - Esbuild needs `define: {global: "globalThis"}` (@pkmn/sim uses Node's `global`).
   - DONE (2026-12-01): search brain plugged in (`site/src/brain.ts`): the 4 guesses run in parallel
     `engine-worker.js` workers, 350 ms each. Bundle trimmed 12.8 MB → 4.5 MB (855 KB gzipped): the bot
     reads `bot/data/dex9.json` (gen 9 tables exported by `bot/gen-dex.ts`) instead of @pkmn/dex, and
     build.mjs stubs @pkmn/sim's gen 1–8 mods and learnsets (unused by gen9randombattle; smoke-tested).
   - TODO: tidy main-menu buttons that need a real server (Ladder, Tournaments, Watch a battle).

   Milestone 3 (TS port) — DONE (2026-12-01): `web/bot/`, byte-identical states on 6,802 decisions
   (`npx tsx parity/check.ts [file]`). Python quirks found while porting (left as-is so behavior matches):
   weather always reads as fresh (poke-env resets its start turn on every upkeep), `lockedmove` /
   `mustrecharge` / `partiallytrapped` / `stockpile*` volatiles never reach the engine, Destiny Bond
   never ends, Boots wrongly deduced for an unrevealed Magic Guard.
   One deliberate difference: `sleep_turns` is capped at 3. poke-env's counter keeps counting Sleep Talk
   turns, and poke-engine's wake-up chance 1/(1+3-turns) divides by zero at 4+, panicking the search
   (found by the Foul Play run; the Python bot fell back to its network there). Affects 3/6,802 recorded
   decisions, all of which would have crashed.
5. **Strength check**: TS bot (Node) vs Foul Play on the local server, 100 games, expect ≈ 40%.
6. **Deploy** — DONE (2026-12-01): https://showdown.jaydenlin.net, GitHub Pages from the `gh-pages`
   branch of NewYorkImperialist/showdown-web (`node site/build.mjs && site/deploy.sh`). DNS: CNAME
   `showdown` → `newyorkimperialist.github.io` at Spaceship; HTTPS enforced. Strength check before
   launch: 23/68 vs Foul Play (Python bot: 32–42/100), run started before the sleep-turns fix.

## Notes

- Package versions are pinned (see package.json). @pkmn/client 0.7.4 needs @pkmn/data 0.10.x.
