// Drive the built server worker like the Showdown client would, for one full battle.
import fs from "node:fs";
const code = fs.readFileSync(new URL("../../dist/js/local/server-worker.js", import.meta.url), "utf8");
const inbox = [];
let room = null, done = false, turns = 0, lastRqid = null;
globalThis.postMessage = (m) => {
  inbox.push(m.data);
  const text = m.data;
  const r = text.match(/^>(battle-[^\n]+)/);
  if (r) room = r[1];
  for (const line of text.split("\n")) {
    if (line.startsWith("|turn|")) turns = +line.split("|")[2];
    if (/^\|(win|tie)\|/.test(line)) { done = line; }
    if (line.startsWith("|request|")) {
      const req = JSON.parse(line.slice(9));
      if (req.wait) continue;
      setTimeout(() => send(`${room}|/choose default|${req.rqid}`), 0);
    }
  }
};
new Function(code)();
const send = (data) => globalThis.onmessage({ data: { type: "send", data } });
globalThis.onmessage({ data: { type: "open" } });
send("|/trn Tester,0,local");
send("|/search gen9randombattle");
const start = Date.now();
while (!done && Date.now() - start < 60000) await new Promise((r) => setTimeout(r, 100));
console.log("first messages:\n" + inbox.slice(0, 4).map((s) => s.slice(0, 120)).join("\n"));
console.log(`room=${room} turns=${turns} result=${done} messages=${inbox.length} in ${Date.now() - start} ms`);
console.log("last:", inbox.at(-1).slice(0, 200));
process.exit(done ? 0 : 1);
