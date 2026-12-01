// Checks that the bot's @pkmn/dex-based Pokedex / move view (web/bot/dex.ts) agrees with
// poke-env 0.16.1's GenData(9) on every field the Python bot reads.
//   cd web && npx tsx parity/check_data.ts
import { readFileSync } from "node:fs";
import { MOVES, POKEDEX } from "../bot/dex.ts";
import { toId } from "../bot/util.ts";

const root = new URL("../../.venv/lib/python3.12/site-packages/poke_env/data/static/", import.meta.url);
const pe: Record<string, any> = JSON.parse(readFileSync(new URL("pokedex/gen9pokedex.json", root), "utf8"));
const peMoves: Record<string, any> = JSON.parse(readFileSync(new URL("moves/gen9moves.json", root), "utf8"));

// GenData.load_pokedex
const other: Record<string, any> = {};
for (const v of Object.values(pe)) for (const f of v.cosmeticFormes ?? []) other[toId(f)] = v;
for (const name of Object.keys(pe)) if (name.startsWith("pikachu") && !["pikachu", "pikachugmax"].includes(name)) other[name + "gmax"] = pe.pikachugmax;
Object.assign(pe, other);
for (const [name, v] of Object.entries(pe)) if (!("baseSpecies" in v)) v.baseSpecies = toId(name);

const j = (x: unknown) => JSON.stringify(x ?? null);
const stats = (s: any) => s && [s.hp, s.atk, s.def, s.spa, s.spd, s.spe];
const diffs: string[] = [];
for (const [id, e] of Object.entries(pe)) {
  const t = POKEDEX[id];
  if (!t) { diffs.push(`${id}: missing in @pkmn/dex`); continue; }
  const f: string[] = [];
  if (j(t.types) !== j(e.types)) f.push(`types ${j(t.types)} vs ${j(e.types)}`);
  if (j(stats(t.baseStats)) !== j(stats(e.baseStats))) f.push("baseStats");
  if (t.weightkg !== e.weightkg) f.push(`weightkg ${t.weightkg} vs ${e.weightkg}`);
  if (j(Object.values(t.abilities ?? {})) !== j(Object.values(e.abilities ?? {}))) f.push(`abilities ${j(t.abilities)} vs ${j(e.abilities)}`);
  for (const k of ["forme", "baseSpecies", "battleOnly", "changesFrom"] as const) if (j((t as any)[k]) !== j(e[k])) f.push(`${k} ${j((t as any)[k])} vs ${j(e[k])}`);
  if (f.length) diffs.push(`${id}: ${f.join("; ")}`);
}
const extra = Object.keys(POKEDEX).filter((id) => !(id in pe));
console.log(`species: ${Object.keys(pe).length} in poke-env, ${diffs.length} differ, ${extra.length} only in @pkmn/dex (${extra.join(" ")})`);
for (const d of diffs) console.log("  " + d);

const mdiffs: string[] = [];
for (const [id, e] of Object.entries(peMoves)) {
  const t = MOVES[id];
  if (!t) { mdiffs.push(`${id}: missing`); continue; }
  const f: string[] = [];
  for (const k of ["pp", "priority", "category", "basePower", "type", "target"] as const) if (j((t as any)[k]) !== j(e[k])) f.push(`${k} ${j((t as any)[k])} vs ${j(e[k])}`);
  if (!!t.flags?.mustpressure !== !!e.flags?.mustpressure) f.push("mustpressure");
  if (("isZ" in t) !== ("isZ" in e)) f.push("isZ");
  if ((t.isMax != null) !== (e.isMax != null)) f.push("isMax");
  if (f.length) mdiffs.push(`${id}: ${f.join("; ")}`);
}
const mextra = Object.keys(MOVES).filter((id) => !(id in peMoves));
console.log(`moves: ${Object.keys(peMoves).length} in poke-env, ${mdiffs.length} differ, ${mextra.length} only in @pkmn/dex (${mextra.join(" ")})`);
for (const d of mdiffs) console.log("  " + d);
