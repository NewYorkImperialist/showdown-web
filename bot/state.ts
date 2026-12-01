// Port of showdown_rl/search.py battle_to_state (stats mode, no cheat): poke-env battle ->
// poke-engine state JSON (fields as in web/engine/src/lib.rs). The opponent's hidden set comes
// from a Sampler: `randomSampler` (the real bot) or `detSampler` (web/parity/dump_python.py's
// deterministic rule, for byte-exact parity checks).

import type { Battle } from "./battle.ts";
import { species as dexSpecies } from "./dex.ts";
import { Pokemon, UNKNOWN_ITEM } from "./pokemon.ts";
import { genLevel, itemOdds, loadSets, speciesKey, statsFor } from "./sets.ts";
import { choice, floorDiv, pyRound, type Rng, sample, shuffle, toId, weightedChoice } from "./util.ts";

// ---- engine JSON types ----------------------------------------------------------------------
export interface JMove { id: string; pp: number; disabled: boolean }
export interface JPokemon {
  fainted_placeholder?: boolean;
  id?: string; level?: number; types?: [string, string]; base_types?: [string, string];
  hp?: number; maxhp?: number; ability?: string; base_ability?: string; item?: string; nature?: string;
  attack?: number; defense?: number; special_attack?: number; special_defense?: number; speed?: number;
  status?: string; sleep_turns?: number; weight_kg?: number; moves?: JMove[]; terastallized?: boolean; tera_type?: string;
}
export interface JSide {
  pokemon: JPokemon[];
  active_index: string;
  side_conditions: Record<string, number>;
  force_switch: boolean;
  force_trapped: boolean;
  volatile_statuses: string[];
  volatile_status_durations: Record<string, number>;
  substitute_health: number;
  attack_boost: number; defense_boost: number; special_attack_boost: number; special_defense_boost: number;
  speed_boost: number; accuracy_boost: number; evasion_boost: number;
  last_used_move: string;
}
export interface JState {
  side_one: JSide;
  side_two: JSide;
  weather: string; weather_turns_remaining: number;
  terrain: string; terrain_turns_remaining: number;
  trick_room: boolean; trick_room_turns_remaining: number;
}

const STATUS: Record<string, string> = { BRN: "burn", FRZ: "freeze", PAR: "paralyze", PSN: "poison", SLP: "sleep", TOX: "toxic" };
const WEATHER: Record<string, string> = {
  RAINDANCE: "rain", SUNNYDAY: "sun", SANDSTORM: "sand", HAIL: "hail", SNOWSCAPE: "snow", DESOLATELAND: "harshsun",
  PRIMORDIALSEA: "heavyrain",
};
const TERRAIN: Record<string, string> = {
  ELECTRIC_TERRAIN: "electricterrain", GRASSY_TERRAIN: "grassyterrain", MISTY_TERRAIN: "mistyterrain",
  PSYCHIC_TERRAIN: "psychicterrain",
};
const VOLATILES = new Set([
  "aquaring", "attract", "charge", "confusion", "curse", "destinybond", "disable", "encore", "flashfire",
  "focusenergy", "gastroacid", "glaiverush", "healblock", "ingrain", "leechseed", "lockedmove", "magnetrise",
  "mustrecharge", "noretreat", "octolock", "partiallytrapped", "perish1", "perish2", "perish3", "roost",
  "saltcure", "slowstart", "smackdown", "stockpile1", "stockpile2", "stockpile3", "substitute", "tarshot",
  "taunt", "throatchop", "torment", "yawn", "protosynthesisatk", "protosynthesisdef", "protosynthesisspa",
  "protosynthesisspd", "protosynthesisspe", "quarkdriveatk", "quarkdrivedef", "quarkdrivespa", "quarkdrivespd",
  "quarkdrivespe",
]);

/** (moves, ability, item, tera) */
export type SampledSet = [string[], string, string, string];

export interface Sampler {
  sampleSet(mon: Pokemon, rng: Rng, factItem: string | null): SampledSet;
  /** Pokemon for the opponent's unseen team slots. */
  unrevealed(battle: Battle, rng: Rng): JPokemon[];
}

// ---- conversion helpers ---------------------------------------------------------------------
function types(mon: Pokemon): [string, string] {
  const names = mon.types.filter((t) => t != null).map((t) => t.toLowerCase()).slice(0, 2);
  const out = [...names, "typeless", "typeless"];
  return [out[0], out[1]];
}

function baseTypes(speciesId: string): [string, string] {
  const names = (dexSpecies(speciesId)?.types ?? []).map((t) => t.toLowerCase()).slice(0, 2);
  const out = [...names, "typeless", "typeless"];
  return [out[0], out[1]];
}

/** Public random-battle estimate: 31 IVs, 85 EVs, neutral nature. */
export function estimatedStats(mon: Pokemon): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [s, base] of Object.entries(mon.baseStats)) {
    const core = floorDiv((2 * base + 31 + 21) * mon.level, 100);
    out[s] = s === "hp" ? core + mon.level + 10 : core + 5;
  }
  return out;
}

function movesJson(ids: string[], pp?: Map<string, number>, usable?: Set<string>): JMove[] {
  const out = ids.slice(0, 4).map((m) => ({ id: m, pp: pp?.get(m) ?? 16, disabled: usable != null && !usable.has(m) }));
  while (out.length < 4) out.push({ id: "none", pp: 0, disabled: true });
  return out;
}

function pePokemon(mon: Pokemon, o: { stats: Record<string, number>; hp: number; maxhp: number; ability: string; item: string; moves: JMove[]; tera: string }): JPokemon {
  return {
    id: mon.species,
    level: mon.level,
    types: types(mon),
    base_types: baseTypes(mon.species),
    hp: o.hp,
    maxhp: o.maxhp,
    ability: o.ability || "none",
    base_ability: o.ability || "none",
    item: o.item || "none",
    nature: "serious",
    attack: o.stats.atk,
    defense: o.stats.def,
    special_attack: o.stats.spa,
    special_defense: o.stats.spd,
    speed: o.stats.spe,
    status: STATUS[mon.status ?? ""] ?? "none",
    // Capped at gen 9's 3 sleep turns. poke-env's counter keeps counting Sleep Talk turns, and
    // poke-engine's wake-up chance is 1 / (1 + 3 - turns): at 4+ it divides by zero and the search
    // panics (the Python bot then fell back to its network). States with 3 or fewer are unchanged.
    sleep_turns: mon.status === "SLP" ? Math.min(mon.statusCounter, 3) : 0,
    weight_kg: mon.weight || 1.0,
    moves: o.moves,
    terastallized: !!mon.isTerastallized,
    tera_type: o.tera,
  };
}

/** encoder_v5._own_tera_type */
function ownTeraType(battle: Battle, mon: Pokemon): string | null {
  const ident = battle.identOf(mon);
  for (const p of battle.lastRequest?.side?.pokemon ?? []) {
    if (p.ident === ident && p.teraType) return p.teraType.toUpperCase() === "???" ? "THREE_QUESTION_MARKS" : p.teraType.toUpperCase();
  }
  return null;
}

function ourPokemon(battle: Battle, mon: Pokemon): JPokemon {
  const stats: Record<string, number> = {};
  for (const [s, v] of Object.entries(estimatedStats(mon))) stats[s] = Math.trunc(mon.stats[s] || v);
  let tera = ownTeraType(battle, mon);
  if (mon.isTerastallized && mon.teraType != null) tera = mon.teraType;
  let usable: Set<string> | undefined;
  if (mon === battle.activePokemon && !battle.forceSwitch) usable = new Set(battle.availableMoves.map((m) => m.id));
  const pp = new Map<string, number>();
  for (const m of mon.moves.values()) pp.set(m.id, m.currentPp);
  return pePokemon(mon, {
    stats,
    hp: mon.fainted ? 0 : Math.trunc(mon.currentHp || 0),
    maxhp: Math.trunc(mon.maxHp || stats.hp),
    ability: mon.ability || "none",
    item: mon.item || "none",
    moves: movesJson([...mon.moves.keys()], pp, usable),
    tera: tera != null ? tera.toLowerCase() : "typeless",
  });
}

/** search._known: revealed moves, ability, item (revealed / deduced / "none"), Tera type. */
export function known(mon: Pokemon, factItem: string | null): [string[], string | null, string | null, string | null] {
  const revealed = [...mon.moves.keys()].filter((m) => m !== "struggle" && m !== "recharge");
  const ability = mon.ability ? toId(mon.ability) : null;
  const tera = mon.isTerastallized && mon.teraType ? mon.teraType.toLowerCase() : null;
  let knownItem = mon.item === UNKNOWN_ITEM ? null : mon.item || "none";
  if (knownItem == null && factItem) knownItem = factItem;
  return [revealed, ability, knownItem, tera];
}

export function oppPokemon(mon: Pokemon, sampler: Sampler, rng: Rng, factItem: string | null): JPokemon {
  const stats = estimatedStats(mon);
  const [moves, ability, item, tera] = sampler.sampleSet(mon, rng, factItem);
  const hp = mon.fainted ? 0 : Math.max(1, pyRound(mon.currentHpFraction * stats.hp));
  return pePokemon(mon, { stats, hp, maxhp: stats.hp, ability, item, moves: movesJson(moves), tera });
}

function sideConditions(conditions: Map<string, number>, turn: number): Record<string, number> {
  const left = (c: string, duration: number) => {
    const start = conditions.get(c);
    return start == null ? 0 : Math.max(1, duration - (turn - start));
  };
  return {
    spikes: conditions.get("SPIKES") ?? 0,
    toxic_spikes: conditions.get("TOXIC_SPIKES") ?? 0,
    stealth_rock: conditions.has("STEALTH_ROCK") ? 1 : 0,
    sticky_web: conditions.has("STICKY_WEB") ? 1 : 0,
    reflect: left("REFLECT", 5),
    light_screen: left("LIGHT_SCREEN", 5),
    aurora_veil: left("AURORA_VEIL", 5),
    tailwind: left("TAILWIND", 4),
    safeguard: left("SAFEGUARD", 5),
    mist: left("MIST", 5),
  };
}

function volatiles(active: Pokemon | null): [Set<string>, Record<string, number>] {
  const names = new Set<string>();
  if (active) {
    for (const effect of active.effects.keys()) {
      const name = effect.toLowerCase().replaceAll("_", "");
      if (VOLATILES.has(name)) names.add(name);
    }
  }
  return [names, {
    confusion: names.has("confusion") ? 2 : 0,
    encore: names.has("encore") ? 2 : 0,
    taunt: names.has("taunt") ? 2 : 0,
    yawn: names.has("yawn") ? 1 : 0,
  }];
}

function side(battle: Battle, ours: boolean, sampler: Sampler, rng: Rng): JSide {
  const team = ours ? battle.team : battle.opponentTeam;
  const active = ours ? battle.activePokemon : battle.opponentActivePokemon;
  const idents = new Map<Pokemon, string>();
  for (const [k, m] of team) idents.set(m, k);
  const mons = [...team.values()];
  if (active && mons.includes(active)) {
    mons.splice(mons.indexOf(active), 1);
    mons.unshift(active);
  }
  const peMons: JPokemon[] = mons.slice(0, 6).map((m) =>
    ours ? ourPokemon(battle, m) : oppPokemon(m, sampler, rng, battle.inference.item(idents.get(m)!)));
  if (!ours) peMons.push(...sampler.unrevealed(battle, rng));
  while (peMons.length < 6) peMons.push({ fainted_placeholder: true });

  const role = ours ? battle.playerRole : battle.opponentRole;
  const last = role ? battle.history.last[role] ?? null : null;
  let lastUsed = "move:none";
  if (active && last != null && active.moves.has(last)) lastUsed = `move:${[...active.moves.keys()].indexOf(last)}`;
  const [names, durations] = volatiles(active);
  if (names.has("encore") && lastUsed === "move:none") {
    names.delete("encore");
    durations.encore = 0;
  }
  const boosts = active ? active.boosts : ({} as Record<string, number>);
  const first = peMons[0];
  return {
    pokemon: peMons.slice(0, 6),
    active_index: "0",
    side_conditions: sideConditions(ours ? battle.sideConditions : battle.opponentSideConditions, battle.turn),
    force_switch: ours && battle.forceSwitch,
    force_trapped: ours && battle.trapped,
    volatile_statuses: [...names].sort(),
    volatile_status_durations: durations,
    substitute_health: names.has("substitute") ? Math.trunc((first.fainted_placeholder ? 100 : first.maxhp!) / 4) : 0,
    attack_boost: (boosts as any).atk ?? 0,
    defense_boost: (boosts as any).def ?? 0,
    special_attack_boost: (boosts as any).spa ?? 0,
    special_defense_boost: (boosts as any).spd ?? 0,
    speed_boost: (boosts as any).spe ?? 0,
    accuracy_boost: (boosts as any).accuracy ?? 0,
    evasion_boost: (boosts as any).evasion ?? 0,
    last_used_move: lastUsed,
  };
}

/** search.battle_to_state */
export function battleToState(battle: Battle, sampler: Sampler, rng: Rng): JState {
  let weather = "none", weatherLeft = 0;
  for (const [w, start] of battle.weather) {
    if (w in WEATHER) { weather = WEATHER[w]; weatherLeft = Math.max(1, 5 - (battle.turn - start)); }
  }
  let terrain = "none", terrainLeft = 0, trickRoom = false, trickRoomLeft = 0;
  for (const [f, start] of battle.fields) {
    if (f in TERRAIN) { terrain = TERRAIN[f]; terrainLeft = Math.max(1, 5 - (battle.turn - start)); }
    else if (f === "TRICK_ROOM") { trickRoom = true; trickRoomLeft = Math.max(1, 5 - (battle.turn - start)); }
  }
  return {
    side_one: side(battle, true, sampler, rng),
    side_two: side(battle, false, sampler, rng),
    weather, weather_turns_remaining: weatherLeft,
    terrain, terrain_turns_remaining: terrainLeft,
    trick_room: trickRoom, trick_room_turns_remaining: trickRoomLeft,
  };
}

// ---- samplers -------------------------------------------------------------------------------
function normalizedRole(role: { moves?: Record<string, number>; abilities?: Record<string, number>; items?: Record<string, number>; teraTypes?: Record<string, number> }) {
  const map = (o: Record<string, number> | undefined, f: (k: string) => string) => {
    const m = new Map<string, number>();
    for (const [k, v] of Object.entries(o ?? {})) m.set(f(k), v);
    return m;
  };
  return {
    moves: map(role.moves, toId),
    abilities: map(role.abilities, toId),
    items: map(role.items, toId),
    teras: map(role.teraTypes, (t) => t.toLowerCase()),
  };
}

function roleWeight(weight: number, r: ReturnType<typeof normalizedRole>, revealed: string[], ability: string | null, tera: string | null, item: string | null): number {
  let w = weight;
  for (const m of revealed) w *= r.moves.get(m)!;
  if (ability != null) w *= r.abilities.get(ability) ?? 0;
  if (tera != null) w *= r.teras.get(tera) ?? 0;
  if (item != null) w *= r.items.get(item) ?? 0;
  return w;
}

function argmax(odds: Map<string, number>): string | null {
  let best: string | null = null, bestV = 0;
  for (const [k, v] of odds) {
    if (!(v > 0)) continue;
    if (best == null || v > bestV || (v === bestV && k < best)) { best = k; bestV = v; }
  }
  return best;
}

/** web/parity/dump_python.py det_sample_set; unseen slots left empty. */
export const detSampler: Sampler = {
  sampleSet(mon, _rng, factItem) {
    const [revealed, ability, knownItem, tera] = known(mon, factItem);
    const itemFilter = knownItem !== null && knownItem !== "none" ? knownItem : null;
    const stats = statsFor(speciesKey(mon));
    let best: { w: number; r: ReturnType<typeof normalizedRole> } | null = null;
    const roles = Object.entries(stats?.roles ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [, role] of roles) {
      const r = normalizedRole(role);
      if (revealed.some((m) => !r.moves.has(m))) continue;
      const w = roleWeight(role.weight ?? 1.0, r, revealed, ability, tera, itemFilter);
      if (w > 0 && (best == null || w > best.w)) best = { w, r };
    }
    if (best == null) return [revealed.slice(0, 4), ability ?? "none", knownItem ?? "none", tera ?? "typeless"];
    const { moves, abilities, items, teras } = best.r;
    const chosen = revealed.slice();
    const rest = [...moves.keys()].filter((m) => !chosen.includes(m))
      .sort((a, b) => moves.get(b)! - moves.get(a)! || (a < b ? -1 : a > b ? 1 : 0));
    chosen.push(...rest.slice(0, Math.max(0, 4 - chosen.length)));
    return [chosen.slice(0, 4), ability ?? argmax(abilities) ?? "none", knownItem ?? argmax(items) ?? "none", tera ?? argmax(teras) ?? "typeless"];
  },
  unrevealed() {
    return [];
  },
};

function weightedPick(rng: Rng, odds: Map<string, number>): string | null {
  const keys = [...odds.keys()].filter((k) => odds.get(k)! > 0);
  return keys.length ? weightedChoice(rng, keys, keys.map((k) => odds.get(k)!)) : null;
}

/** search._sample_from_stats */
function sampleFromStats(mon: Pokemon, rng: Rng, revealed: string[], ability: string | null, tera: string | null, item: string | null): SampledSet | null {
  const stats = statsFor(speciesKey(mon));
  if (!stats) return null;
  const cands: { w: number; r: ReturnType<typeof normalizedRole> }[] = [];
  for (const role of Object.values(stats.roles ?? {})) {
    const r = normalizedRole(role);
    if (revealed.some((m) => !r.moves.has(m))) continue;
    const w = roleWeight(role.weight ?? 1.0, r, revealed, ability, tera, item);
    if (w > 0) cands.push({ w, r });
  }
  if (!cands.length) return null;
  const { moves, abilities, items, teras } = weightedChoice(rng, cands, cands.map((c) => c.w)).r;
  const chosen = revealed.slice();
  const rest = new Map([...moves].filter(([m]) => !chosen.includes(m)));
  for (const [m, f] of [...rest]) {
    if (f >= 0.999 && chosen.length < 4) { chosen.push(m); rest.delete(m); }
  }
  while (chosen.length < 4 && rest.size) {
    const m = weightedPick(rng, rest);
    if (m == null) break; // Python would append None here (all remaining odds 0)
    chosen.push(m);
    rest.delete(m);
  }
  return [chosen, ability ?? weightedPick(rng, abilities) ?? "none", item ?? weightedPick(rng, items) ?? "none",
    tera ?? weightedPick(rng, teras) ?? "typeless"];
}

/** search._sample_set with SET_SOURCE="stats" */
export function sampleSet(mon: Pokemon, rng: Rng, factItem: string | null): SampledSet {
  const [revealed, ability0, knownItem, tera0] = known(mon, factItem);
  let ability = ability0, tera = tera0;
  const sampled = sampleFromStats(mon, rng, revealed, ability, tera, knownItem !== null && knownItem !== "none" ? knownItem : null);
  if (sampled) {
    const [moves, a, item, t] = sampled;
    return [moves, a, knownItem ?? item, t];
  }
  // Fallback: the set list (no item statistics).
  const key = speciesKey(mon);
  const sp = key ? loadSets().get(key) : undefined;
  const moves = revealed.slice();
  if (sp) {
    let roles = sp.roles.filter((r) => revealed.every((m) => r.movepool.includes(m)) && (ability == null || r.abilities.includes(ability)));
    if (!roles.length) roles = sp.roles.slice();
    const role = choice(rng, roles);
    const pool = role.movepool.filter((m) => !moves.includes(m));
    const forced = pool.filter((m) => role.forced.has(m));
    shuffle(rng, pool);
    for (const m of [...forced, ...pool]) {
      if (moves.length >= 4) break;
      if (!moves.includes(m)) moves.push(m);
    }
    if (ability == null && role.abilities.length) ability = choice(rng, role.abilities);
    if (tera == null && role.teraTypes.length) tera = choice(rng, role.teraTypes).toLowerCase();
  }
  const item = knownItem ?? weightedPick(rng, new Map(itemOdds(mon))) ?? "leftovers";
  return [moves, ability ?? "none", item, tera ?? "typeless"];
}

/** search._unrevealed_opponents (stats mode): random random-battle species for unseen slots. */
export function unrevealedOpponents(battle: Battle, rng: Rng): JPokemon[] {
  const seen = new Set([...battle.opponentTeam.values()].map(speciesKey));
  const k = Math.max(0, 6 - battle.opponentTeam.size);
  const keys = sample(rng, [...loadSets().keys()].filter((s) => !seen.has(s)), k);
  return keys.map((key) => {
    const mon = new Pokemon({ species: toId(key) });
    const sp = loadSets().get(key);
    mon.level = genLevel(key) || (sp ? sp.level : 80);
    mon.currentHpOwn = 100;
    mon.maxHpOwn = 100;
    return oppPokemon(mon, randomSampler, rng, null);
  });
}

export const randomSampler: Sampler = { sampleSet, unrevealed: unrevealedOpponents };
