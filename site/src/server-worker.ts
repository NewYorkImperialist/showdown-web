/**
 * A tiny Pokémon Showdown server that runs in a Web Worker, for one visitor.
 *
 * The Showdown client talks to it through sockjs-local.ts exactly as it would talk to a real
 * server over SockJS: the same text protocol (recorded from a real server in
 * web/parity/data/server_transcript.txt). Battles run on @pkmn/sim (Showdown's own engine)
 * with gen9randombattle teams from @pkmn/randoms; the opponent is a "brain" (brain.ts).
 *
 * Supported: naming yourself, the format list, /search and /challenge (both start a battle
 * against the bot), battle choices, /undo, /forfeit, /timer, chat in battles, leaving rooms.
 * Everything else answers politely or is ignored.
 */
import { BattleStreams, Teams } from "@pkmn/sim";
import { TeamGenerators } from "@pkmn/randoms";
import { createBrain, type Brain } from "./brain";

Teams.setGeneratorFactory(TeamGenerators);

const FORMAT_ID = "gen9randombattle";
const FORMAT_NAME = "[Gen 9] Random Battle";
const BOT_NAME = "showdown-rl";
const SETTINGS = JSON.stringify({
  blockChallenges: false, blockPMs: false, ignoreTickets: false, hideBattlesFromTrainerCard: false,
  blockInvites: false, doNotDisturb: false, blockFriendRequests: false,
  allowFriendNotifications: false, displayBattlesToFriends: false, hideLogins: false,
  hiddenNextBattle: false, inviteOnlyNextBattle: false, language: null,
});

const send = (text: string) => postMessage({ type: "msg", data: text });
const toID = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

interface Game {
  roomid: string;
  p1: { write(s: string): void };
  omniscient: { write(s: string): void };
  ended: boolean;
}

// Visitors start with a ready-made name, so "Battle showdown-rl" works in one click (the client asks
// guests for a name first). "Choose name" still renames; a name chosen before is restored on load.
const user = { name: "Trainer" + (1000 + Math.floor(Math.random() * 9000)), named: true, avatar: 1 };
const games = new Map<string, Game>();
let battleCounter = 1;

function updateuser() {
  const shown = user.named ? " " + user.name.trim() : user.name;
  send(`|updateuser|${shown}|${user.named ? 1 : 0}|${user.avatar}|${SETTINGS}`);
}

function updatesearch(searching: string[] = []) {
  const active: Record<string, string> = {};
  for (const g of games.values()) if (!g.ended) active[g.roomid] = FORMAT_NAME;
  send(`|updatesearch|${JSON.stringify({ searching, games: Object.keys(active).length ? active : null })}`);
}

function roomSend(roomid: string, text: string) {
  send(`>${roomid}\n${text}`);
}

// ---- battles -----------------------------------------------------------------------------

async function pump(stream: AsyncIterable<string>, onChunk: (chunk: string) => void | Promise<void>) {
  for await (const chunk of stream) await onChunk(chunk);
}

function startBattle() {
  if (!user.named) {
    // The client asks for a name before searching, but be safe.
    user.named = true;
    updateuser();
  }
  const roomid = `battle-${FORMAT_ID}-${battleCounter++}`;
  const stream = new BattleStreams.BattleStream();
  const streams = BattleStreams.getPlayerStreams(stream);
  const game: Game = { roomid, p1: streams.p1, omniscient: streams.omniscient, ended: false };
  games.set(roomid, game);
  const me = user.name.trim();

  updatesearch();
  roomSend(roomid, `|init|battle\n|title|${me} vs. ${BOT_NAME}\n|j|☆${me}\n|j|☆${BOT_NAME}`);

  const brain: Brain = createBrain(BOT_NAME);

  pump(streams.p1, (chunk) => {
    roomSend(roomid, chunk);
    if (/^\|(win|tie)\b/m.test(chunk)) {
      game.ended = true;
      updatesearch();
    }
  });

  pump(streams.p2, async (chunk) => {
    for (const line of chunk.split("\n")) {
      if (line.startsWith("|error|")) {
        // The brain made an illegal choice: let the simulator pick for it.
        console.warn("bot choice rejected:", line);
        if (!game.ended) streams.p2.write("default");
        continue;
      }
      if (brain.feed(line)) {
        const choice = await brain.choose();
        if (!game.ended) streams.p2.write(choice);
      }
    }
  });

  streams.omniscient.write(
    `>start ${JSON.stringify({ formatid: FORMAT_ID })}\n` +
    `>player p1 ${JSON.stringify({ name: me, avatar: String(user.avatar) })}\n` +
    `>player p2 ${JSON.stringify({ name: BOT_NAME, avatar: "1" })}`,
  );
}

function battleCommand(game: Game, text: string) {
  const [cmd, ...rest] = text.slice(1).split(" ");
  const arg = rest.join(" ");
  switch (cmd) {
    case "choose": {
      // "/choose move 1|3": the part after "|" is the request id, which the sim doesn't need.
      game.p1.write(arg.split("|")[0]);
      return;
    }
    case "undo":
      game.p1.write("undo");
      return;
    case "forfeit":
      if (!game.ended) game.omniscient.write(">forcelose p1");
      return;
    case "timer":
      roomSend(game.roomid, "|inactiveoff|The battle timer is off: take as long as you like.");
      return;
    case "leave":
    case "part":
      if (!game.ended) game.omniscient.write(">forcelose p1");
      game.ended = true;
      games.delete(game.roomid);
      roomSend(game.roomid, "|deinit");
      updatesearch();
      return;
    case "savereplay":
      roomSend(game.roomid, "|raw|<div class=\"infobox\">Replays aren't saved on this site.</div>");
      return;
    default:
      return; // /noreply, /rating, /hidenext, ... are ignored
  }
}

// ---- global commands ---------------------------------------------------------------------

function globalCommand(roomid: string, text: string) {
  const space = text.indexOf(" ");
  const cmd = toID(space < 0 ? text.slice(1) : text.slice(1, space));
  const arg = space < 0 ? "" : text.slice(space + 1);
  switch (cmd) {
    case "trn": {
      const name = arg.split(",")[0].replace(/[|,;]/g, "").trim().slice(0, 18);
      if (!toID(name)) return;
      if (toID(name) === toID(BOT_NAME)) {
        send(`|nametaken|${name}|That name belongs to the bot.`);
        return;
      }
      user.name = name;
      user.named = true;
      updateuser();
      updatesearch();
      return;
    }
    case "avatar": {
      const avatar = arg.split(",")[0].trim();
      if (avatar) user.avatar = avatar as unknown as number;
      updateuser();
      return;
    }
    case "search":
      if (toID(arg) !== FORMAT_ID) {
        send(`|popup|This site only plays ${FORMAT_NAME} against the bot.`);
        return;
      }
      updatesearch([FORMAT_ID]);
      setTimeout(startBattle, 400);
      return;
    case "cancelsearch":
      updatesearch();
      return;
    case "challenge": {
      const [, format] = arg.split(",").map((s) => s.trim());
      if (format && toID(format) !== FORMAT_ID) {
        send(`|popup|The bot only plays ${FORMAT_NAME}.`);
        return;
      }
      startBattle();
      return;
    }
    case "cmd": {
      const [what] = arg.split(" ");
      if (what === "rooms") {
        send(`|queryresponse|rooms|${JSON.stringify({ chat: [], sectionTitles: [], userCount: 1, battleCount: games.size })}`);
      } else if (what === "roomlist") {
        send(`|queryresponse|roomlist|${JSON.stringify({ rooms: {} })}`);
      } else if (what === "userdetails") {
        const id = arg.split(" ")[1] || "";
        send(`|queryresponse|userdetails|${JSON.stringify({ id, userid: id, name: id, avatar: 1, group: " ", rooms: false })}`);
      }
      return;
    }
    case "join":
    case "j": {
      const target = toID(arg);
      if (target === "lobby") {
        roomSend("lobby", `|init|chat\n|title|Lobby\n|users|1, ${user.name.trim()}\n` +
          `|raw|<div class="infobox">Welcome! Click <strong>Battle!</strong> on the left to play ${FORMAT_NAME} against <strong>${BOT_NAME}</strong>, a bot that plans ahead by simulating thousands of possible turns. Everything runs in your browser.</div>`);
      } else if (!games.has(arg.trim())) {
        roomSend(arg.trim(), `|noinit|nonexistent|The room "${arg.trim()}" does not exist.`);
      }
      return;
    }
    case "leave":
    case "part": {
      const target = arg.trim() || roomid;
      const game = games.get(target);
      if (game) battleCommand(game, "/leave");
      else roomSend(target, "|deinit");
      return;
    }
    default:
      return; // /autojoin, /utm, /ignore, /blockchallenges, ... need no answer here
  }
}

function handle(data: string) {
  for (const raw of data.split("\n")) {
    const bar = raw.indexOf("|");
    if (bar < 0) continue;
    const roomid = raw.slice(0, bar);
    const text = raw.slice(bar + 1);
    const game = games.get(roomid);
    if (text.startsWith("/") && !text.startsWith("//")) {
      if (game && ["choose", "undo", "forfeit", "timer", "leave", "part", "savereplay"]
        .includes(text.slice(1).split(" ")[0])) {
        battleCommand(game, text);
      } else {
        globalCommand(roomid, text);
      }
    } else if (game && text.trim()) {
      roomSend(roomid, `|c|☆${user.name.trim()}|${text.replace(/^\/\//, "/")}`);
    }
  }
}

(globalThis as any).onmessage = (e: MessageEvent) => {
  const msg = e.data as { type: string; data?: string };
  if (msg.type === "open") {
    updateuser();
    send(`|formats|,LL|,1|S/V Singles|${FORMAT_NAME},4f`);
    send(`|challstr|4|${crypto.randomUUID().replace(/-/g, "")}`);
  } else if (msg.type === "send" && msg.data) {
    handle(msg.data);
  }
};
