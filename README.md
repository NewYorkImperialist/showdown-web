# showdown-web

Play Pokémon Showdown against **showdown-rl**, a search bot, entirely in your browser:
**[showdown.jaydenlin.net](https://showdown.jaydenlin.net)**

There is no game server. The page is the real Pokémon Showdown client; its connection to a server is
replaced by a small server that runs in a Web Worker in your tab, playing Showdown's own battle engine
([@pkmn/sim](https://github.com/pkmn/ps)) with Gen 9 Random Battle teams. The bot thinks in your tab too:
each turn it guesses the opponent's hidden sets four times from public random-battle statistics and
searches each guess with [poke-engine](https://github.com/pmariglia/poke-engine)'s Monte Carlo tree
search, compiled to WebAssembly and run in parallel workers.

## How it fits together

```
your browser tab
├─ Pokémon Showdown client (smogon/pokemon-showdown-client, built from source, lightly patched)
│    └─ new SockJS(...)  →  site/src/sockjs-local.ts  (in-page stand-in, no network)
├─ site/src/server-worker.ts   rooms, naming, search/challenge, battles on @pkmn/sim
└─ site/src/brain.ts           the bot: bot/ (battle tracking + state building)
     └─ engine workers ×4      engine/ (poke-engine → wasm), one guess each
```

- `bot/` is a TypeScript port of the original Python bot (poke-env + poke-engine). A parity harness
  (`parity/`) replays thousands of recorded decisions and checks that the port builds byte-identical
  engine states. Against [Foul Play](https://github.com/pmariglia/foul-play) on a local server it won
  23 of 68 games, in line with the Python bot's 32–42%.
- `engine/` wraps poke-engine as a plain WebAssembly module (JSON state in, search result out).
  `vendor/poke-engine/` is poke-engine v0.0.48 (MIT) with a host-supplied clock for wasm.
- `site/` builds the static site: Showdown's client plus the files above.
- `PORT.md` has the detailed design notes, test results and **Known bugs (fix next)**: four bot bugs
  to fix first when work resumes.

## Changes to Pokémon Showdown's client

The client is AGPL-3.0; this repository is too. `site/build.mjs` applies all changes at build time:

1. `index.html` loads scripts and styles from this site, swaps the SockJS library for
   `sockjs-local.js`, and hides menu buttons that need a real server (ladder, tournaments, friends).
2. `config/config.js` points the default server at the in-browser server.
3. `js/oldclient/storage.js`: one line, so the client treats this site as its home origin and keeps
   settings and teams in this site's localStorage.

Sprites, sounds and backgrounds load from play.pokemonshowdown.com, as on any Showdown server.

## Building

Needs Node 22.18+, Rust with the `wasm32-unknown-unknown` target, and git.

```sh
npm ci

# Showdown client and the server checkout it builds its data from
git clone https://github.com/smogon/pokemon-showdown-client client-src
git -C client-src checkout 815e2eb90fc6b31e3993a6a4018ddcb0763c84a5
git clone https://github.com/smogon/pokemon-showdown client-src/caches/pokemon-showdown
git -C client-src/caches/pokemon-showdown checkout c0845f33d381402dfcb18ce324c20a94f18af075
(cd client-src/caches/pokemon-showdown && npm ci)
(cd client-src && node build full --no-update)

engine/build.sh          # poke_engine_wasm.wasm
node site/build.mjs      # → dist/
cd dist && python3 -m http.server 8765   # http://127.0.0.1:8765
```

`site/deploy.sh` publishes `dist/` to the `gh-pages` branch.

Tests: `node site/test/smoke.mjs` (a full battle through the server worker), `npx tsc -p .`, and
`npx tsx parity/check.ts FILE` (needs decision recordings made with `parity/dump_python.py`, which
requires the original Python bot).

## Credits and license

Pokémon Showdown client and server by the Smogon/Pokémon Showdown contributors (AGPL-3.0 / MIT);
@pkmn/sim and @pkmn/randoms by pkmn (MIT); poke-engine by pmariglia (MIT). This is an unofficial fan
project, not affiliated with Pokémon Showdown, Smogon, Nintendo, Game Freak or The Pokémon Company.
Pokémon names and images are trademarks of their respective owners.

This repository is licensed under the GNU AGPL-3.0 (see `LICENSE`); `vendor/poke-engine` keeps its
MIT license.
