// Port of the parts of poke_env.battle.pokemon.Pokemon (0.16.1) that the search bot reads.
// Names follow poke-env; types/statuses/effects are stored as poke-env enum member names
// ("FIRE", "PAR", "LEECH_SEED").

import { species as dexSpecies, type SpeciesEntry } from "./dex.ts";
import {
  ACTION_COUNTER_EFFECTS, EFFECT_ALIASES, EFFECT_NAMES, ENDS_ON_TURN_EFFECTS, PROTECT_BREAKING_EFFECTS,
  TURN_COUNTER_EFFECTS,
} from "./effects.ts";
import { Move, MoveSet, retrieveId, shouldBeStored, SPECIAL_MOVES } from "./move.ts";
import { toId } from "./util.ts";

export const UNKNOWN_ITEM = "unknown_item";

const TYPE_NAMES = new Set([
  "BUG", "DARK", "DRAGON", "ELECTRIC", "FAIRY", "FIGHTING", "FIRE", "FLYING", "GHOST", "GRASS", "GROUND",
  "ICE", "NORMAL", "POISON", "PSYCHIC", "ROCK", "STEEL", "WATER", "THREE_QUESTION_MARKS", "STELLAR",
]);
const STATUS_NAMES = new Set(["BRN", "FNT", "FRZ", "PAR", "PSN", "SLP", "TOX"]);

/** PokemonType.from_name */
export function typeFromName(name: string): string {
  if (name === "???") return "THREE_QUESTION_MARKS";
  const t = name.toUpperCase();
  if (!TYPE_NAMES.has(t)) throw new Error(`unknown type ${name}`);
  return t;
}

/** Status[name.upper()] */
export function statusFromName(name: string): string {
  const s = name.toUpperCase();
  if (!STATUS_NAMES.has(s)) throw new Error(`unknown status ${name}`);
  return s;
}

/** Effect.from_showdown_message */
export function effectFromMessage(message: string): string {
  let m = message.replaceAll("item: ", "").replaceAll("move: ", "").replaceAll("ability: ", "");
  m = m.replaceAll(" ", "_").replaceAll("-", "_").toUpperCase();
  if (m === "FALLENUNDEFINED") m = "FALLEN";
  if (EFFECT_NAMES.has(m)) return m;
  if (m in EFFECT_ALIASES) return EFFECT_ALIASES[m];
  return "UNKNOWN";
}

export type Boosts = Record<"accuracy" | "atk" | "def" | "evasion" | "spa" | "spd" | "spe", number>;

export class Pokemon {
  // species related
  baseStatsOwn: Record<string, number> = {};
  possibleAbilities: string[] = [];
  species = "";
  type1 = "NORMAL";
  type2: string | null = null;
  weightkg = 0;

  // individual
  abilityOwn: string | null = null;
  level = 100;
  maxHpOwn: number | null = 0;
  movesSet = new MoveSet();
  name: string | null = null;

  // battle
  active = false;
  boosts: Boosts = { accuracy: 0, atk: 0, def: 0, evasion: 0, spa: 0, spd: 0, spe: 0 };
  currentHpOwn: number | null = 0;
  effects = new Map<string, number>();
  activeTurns = 0;
  terastallized = false;
  terastallizedType: string | null = null;
  item: string | null = UNKNOWN_ITEM;
  lastRequest: any = {};
  lastDetails = "";
  mustRecharge = false;
  stats: Record<string, number | null> = { hp: null, atk: null, def: null, spa: null, spd: null, spe: null };
  status: string | null = null;
  statusCounter = 0;
  temporaryAbilityOwn: string | null = null;
  formeChangeAbilityOwn: string | null = null;
  temporaryBaseStats: Record<string, number> | null = null;
  temporaryTypes: string[] = [];
  dancing = false;
  protectCounter = 0;
  revealed = false;

  constructor(opts: { species?: string; name?: string; request?: any; details?: string }) {
    if (opts.request) this.updateFromRequest(opts.request);
    else if (opts.details) this.updateFromDetails(opts.details);
    else if (opts.species) this.updateFromPokedex(opts.species);
    if (opts.name != null) this.name = opts.name;
  }

  // ---- properties ----
  get ability(): string | null {
    if (this.temporaryAbilityOwn != null) return this.temporaryAbilityOwn;
    if (this.formeChangeAbilityOwn != null) return this.formeChangeAbilityOwn;
    return this.abilityOwn;
  }
  set ability(a: string | null) {
    // poke-env's setter is only called with strings
    if (this.abilityOwn == null) this.abilityOwn = toId(a);
    else this.temporaryAbilityOwn = toId(a);
  }
  get temporaryAbility(): string | null {
    return this.temporaryAbilityOwn;
  }
  set temporaryAbility(a: string | null) {
    this.temporaryAbilityOwn = a != null ? toId(a) : null;
  }
  get formeChangeAbility(): string | null {
    return this.formeChangeAbilityOwn;
  }
  set formeChangeAbility(a: string | null) {
    this.formeChangeAbilityOwn = a != null ? toId(a) : null;
  }
  get baseStats(): Record<string, number> {
    return this.temporaryBaseStats ?? this.baseStatsOwn;
  }
  get baseSpecies(): string {
    return toId(this.dexEntry().baseSpecies);
  }
  dexEntry(): SpeciesEntry {
    const e = dexSpecies(this.species);
    if (!e) throw new Error(`unknown species ${this.species}`);
    return e;
  }
  get currentHp(): number {
    return this.currentHpOwn || 0;
  }
  get maxHp(): number {
    return this.maxHpOwn || 0;
  }
  get currentHpFraction(): number {
    return this.currentHp ? this.currentHp / this.maxHp : 0;
  }
  get fainted(): boolean {
    return this.status === "FNT";
  }
  get isTerastallized(): boolean {
    return this.terastallized;
  }
  get teraType(): string | null {
    return this.terastallizedType;
  }
  get isDynamaxed(): boolean {
    return this.effects.has("DYNAMAX");
  }
  get moves(): Map<string, Move> {
    return this.movesSet.moves;
  }
  get baseMoves(): Map<string, Move> {
    return this.movesSet.baseMoves;
  }
  get transformed(): boolean {
    return this.movesSet.transformMoves != null;
  }
  get weight(): number {
    return this.weightkg;
  }
  get type1Eff(): string {
    if (this.terastallized && this.terastallizedType != null) return this.terastallizedType;
    if (this.temporaryTypes.length > 0) return this.temporaryTypes[0];
    return this.type1;
  }
  get type2Eff(): string | null {
    if (this.terastallized || this.temporaryTypes.length === 1) return null;
    if (this.temporaryTypes.length > 1) return this.temporaryTypes[1];
    return this.type2;
  }
  /** Pokemon.types */
  get types(): string[] {
    const t = [this.type1Eff];
    const t2 = this.type2Eff;
    if (t2 != null) t.push(t2);
    return t;
  }

  // ---- methods ----
  addMove(moveId: string): Move | null {
    const id = retrieveId(moveId);
    const known = this.moves.get(id);
    if (known) return known;
    if (!shouldBeStored(id)) return null;
    if (!this.baseMoves.has(id)) {
      this.baseMoves.set(id, new Move(id, { rawId: moveId, fromTransform: this.transformed }));
    }
    return this.baseMoves.get(id)!;
  }

  boost(stat: string, amount: number): void {
    const b = this.boosts as Record<string, number>;
    if (!(stat in b)) throw new Error(`unknown boost ${stat}`);
    b[stat] = Math.max(-6, Math.min(6, b[stat] + amount));
  }

  cantMove(): void {
    this.dancing = false;
    this.protectCounter = 0;
    if (this.status === "SLP") this.statusCounter += 1;
  }

  clearBoosts(): void {
    for (const k of Object.keys(this.boosts)) (this.boosts as Record<string, number>)[k] = 0;
  }
  clearNegativeBoosts(): void {
    for (const [k, v] of Object.entries(this.boosts)) if (v < 0) (this.boosts as Record<string, number>)[k] = 0;
  }
  clearPositiveBoosts(): void {
    for (const [k, v] of Object.entries(this.boosts)) if (v > 0) (this.boosts as Record<string, number>)[k] = 0;
  }
  clearEffects(): void {
    for (const e of [...this.effects.keys()]) this.endEffect(e);
  }

  cureStatus(status?: string): void {
    if (status && statusFromName(status) === this.status) {
      this.status = null;
      this.statusCounter = 0;
    } else if (status == null && !this.fainted) {
      this.status = null;
    }
  }

  endEffect(effectStr: string): void {
    const effect = effectFromMessage(effectStr);
    this.effects.delete(effect);
    if (effect === "TYPECHANGE") this.temporaryTypes = [];
    else if (effect === "SKILL_SWAP") this.temporaryAbilityOwn = null;
    else if (effect === "QUARK_DRIVE") {
      for (const e of ["QUARKDRIVEATK", "QUARKDRIVEDEF", "QUARKDRIVESPA", "QUARKDRIVESPD", "QUARKDRIVESPE"]) this.effects.delete(e);
    } else if (effect === "PROTOSYNTHESIS") {
      for (const e of ["PROTOSYNTHESISATK", "PROTOSYNTHESISDEF", "PROTOSYNTHESISSPA", "PROTOSYNTHESISSPD", "PROTOSYNTHESISSPE"]) this.effects.delete(e);
    }
  }

  endItem(_item: string): void {
    this.item = null;
  }

  endTurn(): void {
    this.activeTurns += 1;
    if (this.status === "TOX") this.statusCounter += 1;
    for (const effect of [...this.effects.keys()]) {
      if (TURN_COUNTER_EFFECTS.has(effect) && this.effects.has(effect)) this.effects.set(effect, this.effects.get(effect)! + 1);
      if (ENDS_ON_TURN_EFFECTS.has(effect)) this.endEffect(effect);
    }
  }

  faint(): void {
    this.currentHpOwn = 0;
    this.status = "FNT";
    this.temporaryAbility = null;
    this.temporaryBaseStats = null;
    this.movesSet.transformMoves = null;
    this.movesSet.mimicMove = null;
    this.clearEffects();
  }

  formeChange(speciesStr: string): void {
    this.updateFromPokedex(speciesStr.split(",")[0], false);
  }

  identifiesAs(ident: string): boolean {
    const base = this.baseSpecies;
    return base === toId(ident) || ident.split("-").map(toId).includes(base);
  }

  moved(moveId: string, failed = false, use = true, reveal = true, pressure = false): void {
    this.mustRecharge = false;
    let move: Move | null = null;
    if (reveal) move = this.addMove(moveId);
    if (use) {
      if (move) move.use(pressure);
      for (const m of this.moves.values()) m.isLastUsed = m === move;
    }
    if (move && move.isProtectCounter && !failed) this.protectCounter += 1;
    else this.protectCounter = 0;
    if (this.status === "SLP") this.statusCounter += 1;

    if (this.effects.has("GLAIVE_RUSH")) this.endEffect("Glaive Rush");
    else if (this.effects.has("CHARGE") && move && move.basePower > 0 && move.type === "ELECTRIC" && use) this.endEffect("Charge");
    else if (this.effects.has("FLASH_FIRE") && move && move.basePower > 0 && move.type === "FIRE" && use) this.endEffect("Flash Fire");
  }

  setBoost(stat: string, amount: number): void {
    (this.boosts as Record<string, number>)[stat] = amount;
  }

  setHpStatus(hpStatus: string, store = false): void {
    if (hpStatus === "0 fnt") {
      this.currentHpOwn = 0;
      this.status = "FNT";
      return;
    }
    let hp: string;
    if (hpStatus.includes(" ")) {
      const parts = hpStatus.split(" ");
      hp = parts[0];
      this.status = statusFromName(parts[1]);
      if (this.status === "SLP" && this.effects.has("YAWN")) this.endEffect("yawn");
    } else {
      hp = hpStatus;
      this.status = null;
    }
    const [cur, max] = [...hp].filter((c) => "0123456789/".includes(c)).join("").split("/");
    this.currentHpOwn = parseInt(cur, 10);
    this.maxHpOwn = parseInt(max, 10);
    if (store) this.stats.hp = this.maxHpOwn;
  }

  startEffect(effectStr: string, details?: any): void {
    const effect = effectFromMessage(effectStr);
    if (!this.effects.has(effect)) this.effects.set(effect, 0);
    else if (ACTION_COUNTER_EFFECTS.has(effect)) this.effects.set(effect, this.effects.get(effect)! + 1);
    if (PROTECT_BREAKING_EFFECTS.has(effect)) this.protectCounter = 0;
    if (effect === "TYPECHANGE" && details != null) {
      this.temporaryTypes = String(details).split("/").map(typeFromName);
    } else if (effect === "SKILL_SWAP" && details && details.length) {
      if (this.ability == null) this.ability = details[1];
      this.temporaryAbility = details[0];
    }
  }

  switchIn(details?: string): void {
    this.active = true;
    if (details) this.updateFromDetails(details);
    this.revealed = true;
  }

  switchOut(fields: Map<string, number>): void {
    if (this.ability === "regenerator" && (this.item === "abilityshield" || !fields.has("NEUTRALIZING_GAS")) && this.status !== "FNT") {
      this.currentHpOwn = Math.min(Math.trunc(this.currentHp + this.maxHp / 3), this.maxHp);
    }
    this.active = false;
    this.clearBoosts();
    this.clearEffects();
    this.activeTurns = 0;
    this.mustRecharge = false;
    this.protectCounter = 0;
    this.temporaryAbility = null;
    this.temporaryBaseStats = null;
    this.movesSet.transformMoves = null;
    this.movesSet.mimicMove = null;
    this.temporaryTypes = [];
    if (this.status === "TOX") this.statusCounter = 0;
    for (const m of this.moves.values()) m.isLastUsed = false;
  }

  terastallize(type: string): void {
    this.terastallizedType = typeFromName(type);
    this.terastallized = true;
    this.temporaryTypes = [];
  }

  transform(into: Pokemon): void {
    const e = dexSpecies(into.species);
    if (!e) throw new Error(`unknown species ${into.species}`);
    this.weightkg = e.weightkg;
    this.temporaryBaseStats = e.baseStats;
    if (into.ability != null) this.temporaryAbilityOwn = into.ability;
    this.temporaryTypes = e.types.map(typeFromName);
    const ms = new MoveSet();
    for (const m of into.moves.values()) ms.baseMovesOwn.set(m.id, new Move(m.id, { fromTransform: true }));
    this.movesSet.transformMoves = ms;
    this.boosts = { ...into.boosts };
  }

  updateFromPokedex(speciesName: string, storeSpecies = true): void {
    const id = toId(speciesName);
    const e = dexSpecies(id);
    if (!e) throw new Error(`unknown species ${speciesName}`);
    if (storeSpecies) this.species = id;
    this.baseStatsOwn = e.baseStats;
    this.type1 = typeFromName(e.types[0]);
    this.type2 = e.types.length === 1 ? null : typeFromName(e.types[1]);
    const forme = e.forme;
    if (forme != null && (forme.startsWith("Mega") || ["Primal", "Stellar", "Terastal"].includes(forme) || forme.endsWith("-Tera"))) {
      this.formeChangeAbility = e.abilities["0"];
    } else if (this.formeChangeAbility == null) {
      this.possibleAbilities = Object.values(e.abilities).map(toId);
      if (this.possibleAbilities.length === 1) this.abilityOwn = this.possibleAbilities[0];
    } else {
      this.formeChangeAbility = null;
    }
    this.weightkg = e.weightkg;
  }

  updateFromDetails(details: string): void {
    if (details === this.lastDetails) return;
    this.lastDetails = details;
    if (details.includes(", shiny")) details = details.replaceAll(", shiny", "");
    const split = details.split(", ");
    for (let i = 0; i < split.length; i++) {
      if (split[i].startsWith("tera:")) {
        this.terastallizedType = typeFromName(split[i].slice(5));
        split.splice(i, 1);
        break;
      }
    }
    let speciesName: string;
    let level: string | null = null;
    if (split.length === 3) [speciesName, level] = split;
    else if (split.length === 2) {
      speciesName = split[0];
      if (split[1].startsWith("L")) level = split[1];
    } else speciesName = toId(split[0]);
    this.level = level ? parseInt(level.slice(1), 10) : 100;
    if (speciesName !== this.species) this.updateFromPokedex(speciesName);
  }

  updateFromRequest(req: any): void {
    this.active = req.active;
    if (this.ability == null) this.ability = req.baseAbility;
    if ("ability" in req && req.ability !== req.baseAbility) this.temporaryAbility = req.ability;
    this.lastRequest = req;
    this.setHpStatus(req.condition, true);
    this.name = String(req.ident).slice(4);
    this.item = req.item;
    this.updateFromDetails(req.details);
    for (const m of req.moves) this.addMove(m);
    if (req.stats) for (const [k, v] of Object.entries(req.stats)) this.stats[k] = v as number;
  }

  wasIllusioned(fields: Map<string, number>): void {
    this.currentHpOwn = null;
    this.maxHpOwn = null;
    this.status = null;
    const last = this.lastRequest;
    this.lastRequest = null;
    if (last && Object.keys(last).length) this.updateFromRequest(last);
    this.switchOut(fields);
  }

  availableMovesFromRequest(request: any): Move[] {
    const out: Move[] = [];
    if (this.effects.has("COMMANDER")) return out;
    const ids: string[] = request.moves.filter((m: any) => !m.disabled).map((m: any) => m.id);
    for (const id of ids) {
      const known = this.moves.get(id);
      if (known) out.push(known); // dynamax not in gen 9
      else if (SPECIAL_MOVES.has(id)) out.push(new Move(id));
      else if (id === "hiddenpower" && [...this.moves.keys()].filter((k) => k.startsWith("hiddenpower")).length === 1) {
        out.push([...this.moves.entries()].find(([k]) => k.startsWith("hiddenpower"))![1]);
      } else out.push(new Move(id));
    }
    return out;
  }
}
