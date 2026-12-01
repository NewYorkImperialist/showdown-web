// Milestone 5 strength check: the TS search bot (web/bot) plays on a real Showdown server.
//
//   cd web && npx tsx parity/play_server.ts OPPONENT N_GAMES [--ms 350] [--samples 4]
//        [--out parity/data/play_results.jsonl] [--decisions parity/data/play_decisions.jsonl]
//        [--port 8000] [--name TSBotNNNN] [--accept]
//
// OPPONENT is the account to challenge (e.g. foulplaylocal). With --accept the bot instead waits for
// challenges from OPPONENT (handy when a poke-env player sends them). It plays one game at a time,
// waiting 3 s before each challenge like scripts/search_eval.py. Each decision runs the same steps
// as web/site/src/brain.ts (4 guesses, engine.mcts(state, 350 ms) each, sequential here), then
// sends `/choose <choice>|<rqid>`. One JSON line per finished game goes to --out; one compact line
// per searched decision to --decisions (iteration counts, timing) for diagnosing strength.
import { appendFileSync, readFileSync } from "node:fs";
import { loadEngine } from "../engine/engine.mjs";
import { Battle, addResult, legalOptions, actionToChoice, pickFromPolicy, searchStates } from "../bot/index.ts";

const argv = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const VALUED = new Set(["--ms", "--samples", "--out", "--decisions", "--port", "--name", "--failures"]);
const positional = argv.filter((a, i) => !a.startsWith("--") && !VALUED.has(argv[i - 1]));
const OPPONENT = (positional[0] ?? "foulplaylocal").toLowerCase().replace(/[^a-z0-9]/g, "");
const N_GAMES = Number(positional[1] ?? 1);
const MS = Number(flag("ms", "350"));
const SAMPLES = Number(flag("samples", "4"));
const PORT = Number(flag("port", "8000"));
const NAME = flag("name", `TSBot${Math.floor(1000 + Math.random() * 9000)}`);
const OUT = flag("out", new URL("data/play_results.jsonl", import.meta.url).pathname);
const DECISIONS = flag("decisions", new URL("data/play_decisions.jsonl", import.meta.url).pathname);
const FAILURES = flag("failures", new URL("data/play_failures.jsonl", import.meta.url).pathname);
const ACCEPT = argv.includes("--accept");
const STALL_MS = 10 * 60_000; // no battle message for this long: forfeit and move on
const CHALLENGE_TIMEOUT_MS = 90_000;

const engine = await loadEngine(readFileSync(new URL("../engine/target/wasm32-unknown-unknown/release/poke_engine_wasm.wasm", import.meta.url)));
const log = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);

// ---- per-game state ------------------------------------------------------------------------------

interface Game {
  room: string;
  battle: Battle;
  start: number;
  lastMsg: number;
  decisions: number;
  searched: number;
  decisionMs: number[];
  iterations: number[];
  searchFailures: number;
  errors: string[]; // |error| lines from the server (rejected choices)
  unmatched: number; // decisions where the engine proposed options the port did not map
  defaults: number;
  lastRqid: number | null;
  lines: string[]; // everything fed to the Battle, for reproducing search failures
  defaultedRqid: number | null;
}

let game: Game | null = null;
let played = 0, won = 0;
let waitingSince = 0;
let challengeTimer: NodeJS.Timeout | null = null;

// ---- connection ----------------------------------------------------------------------------------

const ws = new WebSocket(`ws://localhost:${PORT}/showdown/websocket`);
const send = (s: string) => ws.send(s);

ws.onopen = () => log(`connected as ${NAME}, opponent ${OPPONENT}, ${N_GAMES} games, ${SAMPLES} x ${MS} ms`);
ws.onclose = () => { log("connection closed"); process.exit(played >= N_GAMES ? 0 : 1); };
ws.onerror = (e) => log(`websocket error ${(e as any).message ?? e}`);
ws.onmessage = (e) => {
  try { onMessage(String(e.data)); } catch (err) { log(`handler error: ${(err as Error).stack}`); }
};

function onMessage(data: string) {
  let room = "";
  let lines = data.split("\n");
  if (lines[0].startsWith(">")) { room = lines[0].slice(1); lines = lines.slice(1); }
  if (room.startsWith("battle-")) return onBattle(room, lines);
  for (const line of lines) {
    const parts = line.split("|");
    if (parts[1] === "challstr") send(`|/trn ${NAME},0,`);
    else if (parts[1] === "updateuser" && parts[2].trim() === NAME && parts[3] === "1") {
      log("logged in");
      send("|/utm null");
      nextGame();
    } else if (parts[1] === "pm" && ACCEPT && /\/challenge/.test(line) && toId(parts[2]) === OPPONENT) {
      send("|/utm null");
      send(`|/accept ${OPPONENT}`);
    } else if (parts[1] === "popup") log(`popup: ${parts.slice(2).join("|")}`);
  }
}

const toId = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function nextGame() {
  if (played >= N_GAMES) { log(`done: won ${won}/${played}`); ws.close(); return; }
  waitingSince = Date.now();
  if (ACCEPT) return;
  setTimeout(() => {
    if (game) return;
    send("|/utm null");
    send(`|/challenge ${OPPONENT}, gen9randombattle`);
    challengeTimer = setTimeout(() => {
      if (!game) { log("no battle started; challenging again"); send(`|/cancelchallenge ${OPPONENT}`); nextGame(); }
    }, CHALLENGE_TIMEOUT_MS);
  }, 3000);
}

// ---- battles -------------------------------------------------------------------------------------

function onBattle(room: string, lines: string[]) {
  if (lines[0] === "|init|battle") {
    if (challengeTimer) clearTimeout(challengeTimer);
    if (game && game.room !== room) { log(`new battle ${room} while ${game.room} running; forfeiting old`); send(`${game.room}|/forfeit`); }
    game = {
      room, battle: new Battle(NAME), start: Date.now(), lastMsg: Date.now(), decisions: 0, searched: 0,
      decisionMs: [], iterations: [], searchFailures: 0, errors: [], unmatched: 0, defaults: 0,
      lastRqid: null, defaultedRqid: null, lines: [],
    };
    log(`battle ${room} started`);
  }
  if (!game || game.room !== room) return; // e.g. a stale room
  game.lastMsg = Date.now();
  for (const line of lines) {
    const kind = line.split("|")[1];
    if (kind === "error") {
      game.errors.push(line.slice(0, 200));
      log(`${room} ${line.slice(0, 200)}`);
      // "[Unavailable choice]" is followed by a fresh request (we decide again); otherwise default.
      if (!line.includes("[Unavailable choice]") && game.defaultedRqid !== game.lastRqid) {
        game.defaultedRqid = game.lastRqid;
        game.defaults++;
        send(`${room}|/choose default${game.lastRqid != null ? `|${game.lastRqid}` : ""}`);
      }
      continue;
    }
    game.lines.push(line);
    const isRequest = game.battle.feedLine(line);
    if (isRequest) {
      const body = line.slice("|request|".length);
      if (body) game.lastRqid = JSON.parse(body).rqid ?? null;
      if (!game.battle.wait && body) decide(game);
    }
    if (game.battle.finished) return finish(game);
  }
}

function decide(g: Game) {
  const battle = g.battle;
  const t0 = performance.now();
  let choice: string;
  const options = legalOptions(battle);
  g.decisions++;
  let iters = 0, failed = false, unmatched: string[] = [];
  if (options.size === 1) choice = actionToChoice(battle, [...options.values()][0]) ?? "default";
  else if (options.size === 0) choice = "default";
  else {
    let current: unknown = null;
    try {
      const states = searchStates(battle, SAMPLES);
      const totals = new Map<string, number>();
      for (const s of states) {
        current = s;
        const r = engine.mcts(s, MS);
        iters += r.iteration_count;
        addResult(totals, r);
      }
      const norm = [...totals.values()].reduce((a, b) => a + b, 0) || 1;
      const policy = new Map([...totals].map(([k, v]) => [k, v / norm]));
      unmatched = [...policy.keys()].filter((k) => !options.has(k));
      choice = pickFromPolicy(battle, policy) ?? "default";
      g.searched++;
      g.iterations.push(iters);
      if (unmatched.length) g.unmatched++;
    } catch (err) {
      failed = true;
      g.searchFailures++;
      log(`${g.room} search failed turn ${battle.turn}: ${(err as Error).message.slice(0, 300)}`);
      choice = "default";
      // Reproduction: the lines so far + the state the engine rejected.
      appendFileSync(FAILURES, JSON.stringify({ battle: g.room, user: NAME, turn: battle.turn,
        error: (err as Error).message, state: current, lines: g.lines }) + "\n");
    }
  }
  const ms = performance.now() - t0;
  g.decisionMs.push(ms);
  if (choice === "default") g.defaults++;
  if (options.size > 1) {
    appendFileSync(DECISIONS, JSON.stringify({
      b: g.room.split("-").pop(), t: battle.turn, n: options.size, c: choice, it: iters, ms: Math.round(ms),
      ...(failed ? { fail: 1 } : {}), ...(unmatched.length ? { um: unmatched } : {}),
    }) + "\n");
  }
  send(`${g.room}|/choose ${choice}${g.lastRqid != null ? `|${g.lastRqid}` : ""}`);
}

function finish(g: Game) {
  const b = g.battle;
  played++;
  if (b.won) won++;
  const dm = g.decisionMs;
  const rec = {
    time: new Date().toISOString().slice(0, 19), bot: "ts", opponent: OPPONENT, samples: SAMPLES, ms: MS,
    battle: g.room, won: !!b.won, turns: b.turn, seconds: Math.round((Date.now() - g.start) / 1000),
    decisions: g.decisions, searched: g.searched,
    avg_decision_ms: dm.length ? Math.round(dm.reduce((a, x) => a + x, 0) / dm.length) : 0,
    max_decision_ms: dm.length ? Math.round(Math.max(...dm)) : 0,
    avg_iterations: g.iterations.length ? Math.round(g.iterations.reduce((a, x) => a + x, 0) / g.iterations.length) : 0,
    search_failures: g.searchFailures, rejected: g.errors.length, defaults: g.defaults, unmatched: g.unmatched,
    parse_errors: b.errors.length, ...(g.errors.length ? { error_lines: g.errors.slice(0, 5) } : {}),
    ...(b.errors.length ? { parse_error_lines: b.errors.slice(0, 3).map((s) => s.slice(0, 200)) } : {}),
  };
  appendFileSync(OUT, JSON.stringify(rec) + "\n");
  log(`[${played}/${N_GAMES}] ${g.room}: ${b.won ? "TS BOT WON" : "lost"} in ${b.turn} turns | ${rec.avg_decision_ms} ms/decision `
    + `(max ${rec.max_decision_ms}) | running ${won}/${played}`);
  send(`|/leave ${g.room}`);
  game = null;
  nextGame();
}

// Stall watchdog: a battle that goes silent (opponent crashed) is forfeited and not counted.
setInterval(() => {
  if (game && Date.now() - game.lastMsg > STALL_MS) {
    log(`${game.room} stalled; forfeiting (not counted)`);
    appendFileSync(OUT, JSON.stringify({ time: new Date().toISOString().slice(0, 19), bot: "ts", opponent: OPPONENT, battle: game.room, aborted: true }) + "\n");
    send(`${game.room}|/forfeit`);
    send(`|/leave ${game.room}`);
    game = null;
    nextGame();
  }
}, 30_000);
