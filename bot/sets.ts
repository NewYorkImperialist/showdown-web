// Random-battle set knowledge: showdown_rl/randbats_sets.py (species_key, load_sets, set_beliefs),
// encoder_v4._STATS / item_odds, and randbats_gen.level.

import levelsJson from "./data/randbats_levels.json" with { type: "json" };
import setsJson from "./data/randbats_sets.json" with { type: "json" };
import statsJson from "./data/randbats_stats_gen9.json" with { type: "json" };
import { species as dexSpecies } from "./dex.ts";
import type { Pokemon } from "./pokemon.ts";
import { toId } from "./util.ts";

// ---- stats file (encoder_v4._STATS) -----------------------------------------------------------
export interface StatRole {
  weight?: number;
  abilities?: Record<string, number>;
  items?: Record<string, number>;
  teraTypes?: Record<string, number>;
  moves?: Record<string, number>;
}
export interface StatEntry {
  level?: number;
  abilities?: Record<string, number>;
  items?: Record<string, number>;
  roles?: Record<string, StatRole>;
}
export const STATS: Record<string, StatEntry> = {};
for (const [k, v] of Object.entries(statsJson as Record<string, StatEntry>)) STATS[toId(k)] = v;

export function statsFor(key: string | null): StatEntry | undefined {
  const k = key ?? "";
  return Object.prototype.hasOwnProperty.call(STATS, k) ? STATS[k] : undefined;
}

// ---- sets file (randbats_sets.load_sets) ------------------------------------------------------
const MAX_MOVES = 4;
const ALWAYS_FORCED = ["nightshade", "revelationdance", "revivalblessing", "stickyweb"];
const IGNORED_MOVES = new Set(["struggle", "recharge"]);

const uniq = (xs: string[]) => [...new Set(xs)];

export class Role {
  name: string;
  movepool: string[];
  abilities: string[];
  teraTypes: string[];
  forced: Set<string>;
  constructor(raw: any) {
    this.name = raw.role;
    this.movepool = uniq(raw.movepool.map(toId));
    this.abilities = uniq((raw.abilities ?? []).map(toId));
    this.teraTypes = raw.teraTypes ?? [];
    let forced: string[] = [];
    if (this.movepool.length > MAX_MOVES) {
      const pool = new Set(this.movepool);
      if (this.name === "Tera Blast user" && pool.has("terablast")) forced.push("terablast");
      if (pool.has("facade") && this.abilities.includes("guts")) forced.push("facade");
      forced.push(...ALWAYS_FORCED.filter((m) => pool.has(m)));
      forced = forced.slice(0, MAX_MOVES);
    }
    this.forced = new Set(forced);
  }
}

export class SpeciesSets {
  key: string;
  level: number;
  roles: Role[];
  allMoves: Set<string>;
  allAbilities: Set<string>;
  allTeras: Set<string>;
  constructor(key: string, raw: any) {
    this.key = key;
    this.level = parseInt(raw.level ?? 80, 10);
    this.roles = raw.sets.map((s: any) => new Role(s));
    this.allMoves = new Set(this.roles.flatMap((r) => r.movepool));
    this.allAbilities = new Set(this.roles.flatMap((r) => r.abilities));
    this.allTeras = new Set(this.roles.flatMap((r) => r.teraTypes.map((t) => t.toLowerCase())));
  }
}

let setsCache: Map<string, SpeciesSets> | null = null;
export function loadSets(): Map<string, SpeciesSets> {
  if (!setsCache) {
    setsCache = new Map();
    for (const [k, v] of Object.entries(setsJson as Record<string, any>)) setsCache.set(k, new SpeciesSets(k, v));
  }
  return setsCache;
}

/** randbats_gen.level(species) (data/randbats_sets_gen9.json exists, so this is what Python uses). */
export function genLevel(key: string): number | undefined {
  return (levelsJson as Record<string, number>)[key];
}

// ---- species mapping ------------------------------------------------------------------------
const keyCache = new Map<string, string | null>();
export function speciesKeyFromId(speciesId: string): string | null {
  if (keyCache.has(speciesId)) return keyCache.get(speciesId)!;
  const out = computeKey(speciesId);
  keyCache.set(speciesId, out);
  return out;
}

function computeKey(speciesId: string): string | null {
  const sets = loadSets();
  const sid = toId(speciesId ?? "");
  if (!sid) return null;
  if (sets.has(sid)) return sid;
  const entry = dexSpecies(sid);
  const candidates: string[] = [];
  if (entry) {
    const bo = entry.battleOnly;
    if (typeof bo === "string") candidates.push(bo);
    else if (Array.isArray(bo)) candidates.push(...bo);
    if (entry.changesFrom) candidates.push(entry.changesFrom);
    const forme = String(entry.forme ?? "");
    if (entry.baseSpecies && !["Alola", "Galar", "Hisui", "Paldea"].some((r) => forme.includes(r))) {
      candidates.push(entry.baseSpecies);
    }
  }
  for (const suffix of ["gmax", "tera", "totem"]) if (sid.endsWith(suffix)) candidates.push(sid.slice(0, -suffix.length));
  for (const c of candidates) {
    const cid = toId(c);
    if (sets.has(cid)) return cid;
    if (cid !== sid && dexSpecies(cid)) {
      const hop = speciesKeyFromId(cid);
      if (hop != null) return hop;
    }
  }
  return null;
}

/** randbats_sets.species_key */
export function speciesKey(mon: Pokemon): string | null {
  let key = speciesKeyFromId(mon.species ?? "");
  if (key == null) {
    try {
      key = speciesKeyFromId(mon.baseSpecies);
    } catch {
      key = null;
    }
  }
  return key;
}

// ---- posterior (set_beliefs), used by item_odds in the fallback sampler ----------------------
function comb(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

function moveModel(role: Role, revealed: Set<string>): [number, Map<string, number>] {
  const pool = role.movepool;
  const poolSet = new Set(pool);
  for (const m of revealed) if (!poolSet.has(m)) return [0, new Map()];
  if (pool.length <= MAX_MOVES) return [1, new Map(pool.map((m) => [m, 1]))];
  const forced = role.forced;
  const freePool = pool.length - forced.size;
  const slots = MAX_MOVES - forced.size;
  const r = [...revealed].filter((m) => !forced.has(m)).length;
  if (r > slots) return [0, new Map()];
  const lik = slots > 0 ? comb(freePool - r, slots - r) / comb(freePool, slots) : 1;
  const rest = freePool - r;
  const pOther = rest > 0 ? (slots - r) / rest : 0;
  return [lik, new Map(pool.map((m) => [m, forced.has(m) || revealed.has(m) ? 1 : pOther]))];
}

export interface Beliefs {
  roles: Map<string, number>;
}

/** randbats_sets.set_beliefs (roles only: all item_odds reads) */
export function setBeliefs(mon: Pokemon): Beliefs {
  const key = speciesKey(mon);
  if (key == null) return { roles: new Map() };
  const sp = loadSets().get(key)!;
  const revealedMoves = new Set(
    [...mon.baseMoves.keys()].map(toId).filter((m) => !IGNORED_MOVES.has(m)),
  );
  let ability: string | null = mon.abilityOwn ?? mon.ability;
  ability = ability ? toId(ability) : null;
  let tera: string | null = mon.isTerastallized && mon.teraType ? mon.teraType.toLowerCase() : null;

  const known = new Set([...revealedMoves].filter((m) => sp.allMoves.has(m)));
  if (ability != null && !sp.allAbilities.has(ability)) ability = null;
  if (tera != null && !sp.allTeras.has(tera)) tera = null;

  const score = (useMoves: Set<string>, useAb: string | null, useTera: string | null) =>
    sp.roles.map((role) => {
      let [lik] = moveModel(role, useMoves);
      if (lik <= 0) return 0;
      if (useAb != null) lik *= role.abilities.includes(useAb) ? 1 / role.abilities.length : 0;
      if (useTera != null) {
        const teras = role.teraTypes.map((t) => t.toLowerCase());
        lik *= teras.includes(useTera) ? 1 / teras.length : 0;
      }
      return lik;
    });
  let scored = score(known, ability, tera);
  if (scored.reduce((a, b) => a + b, 0) <= 0) scored = score(new Set(), null, null);
  const total = scored.reduce((a, b) => a + b, 0);
  const roles = new Map<string, number>();
  sp.roles.forEach((role, i) => roles.set(role.name, (roles.get(role.name) ?? 0) + scored[i] / total));
  return { roles };
}

/** encoder_v4.item_odds: top-3 item guesses for an opposing Pokemon. */
export function itemOdds(mon: Pokemon): [string, number][] {
  const stats = statsFor(speciesKey(mon));
  if (!stats) return [];
  let totals = new Map<string, number>();
  const roles = setBeliefs(mon).roles;
  const statRoles = stats.roles ?? {};
  const matched = [...roles].filter(([r]) => r in statRoles);
  if (matched.length) {
    const norm = matched.reduce((a, [, p]) => a + p, 0) || 1;
    for (const [role, p] of matched) {
      for (const [item, q] of Object.entries(statRoles[role].items ?? {})) totals.set(item, (totals.get(item) ?? 0) + (p / norm) * q);
    }
  } else {
    totals = new Map(Object.entries(stats.items ?? {}));
  }
  const ranked = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 3); // stable, like Python's sorted
  return ranked.map(([item, p]) => [toId(item), p]);
}
