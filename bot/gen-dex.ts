// Writes bot/data/dex9.json: @pkmn/dex's raw gen 9 Species and Moves tables, which are all the bot
// reads. Loading this file instead of @pkmn/dex keeps every other generation out of the browser
// bundle. Rerun after upgrading @pkmn/dex:  cd web && npx tsx bot/gen-dex.ts
import { writeFileSync } from "node:fs";
import { Dex } from "@pkmn/dex";

const raw = Dex.forGen(9).data as unknown as { Species: object; Moves: object };
const out = JSON.stringify({ Species: raw.Species, Moves: raw.Moves });
writeFileSync(new URL("./data/dex9.json", import.meta.url), out);
console.log(`bot/data/dex9.json: ${(out.length / 1024).toFixed(0)} KB`);
