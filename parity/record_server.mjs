// Record what a real Showdown server sends a client: connect, rename, search, battle start, one turn.
const URL = "ws://localhost:8000/showdown/websocket";
const log = [];
function client(name) {
  const ws = new WebSocket(URL);
  const c = { ws, name, inbox: [] };
  ws.onmessage = (e) => { log.push(`[${name}] << ${e.data}`); c.inbox.push(e.data); c.onmsg?.(e.data); };
  c.send = (s) => { log.push(`[${name}] >> ${s}`); ws.send(s); };
  return new Promise((res) => (ws.onopen = () => res(c)));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const a = await client("Alice"), b = await client("Bob");
await wait(800);
a.send("|/trn RecAlice,0,"); b.send("|/trn RecBob,0,");
await wait(800);
a.send("|/cmd rooms"); a.send("|/autojoin");
await wait(500);
a.send("|/utm null"); a.send("|/challenge recbob, gen9randombattle");
await wait(800);
b.send("|/utm null"); b.send("|/accept recalice");
await wait(1500);
const room = (a.inbox.join("\n").match(/>(battle-gen9randombattle-\d+)/) || [])[1];
a.send(`${room}|/choose move 1|`); b.send(`${room}|/choose move 1|`);
await wait(1500);
a.send(`${room}|hello from alice`);
await wait(500);
a.send(`${room}|/forfeit`);
await wait(1000);
a.send("|/search gen9randombattle");
await wait(800);
a.send("|/cancelsearch");
await wait(500);
console.log(log.join("\n"));
process.exit(0);
