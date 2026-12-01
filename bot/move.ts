// Subset of poke_env.battle.move (Move, MoveSet) that the search bot reads: ids, PP tracking,
// last-used flag, and the static data used by Pokemon.moved / Battle._pressure_on.

import { move as moveEntry, MOVES, type MoveEntry } from "./dex.ts";
import { toId } from "./util.ts";

export const SPECIAL_MOVES = new Set(["struggle", "recharge", "fight"]);
const PROTECT_COUNTER_MOVES = new Set([
  "protect", "detect", "endure", "spikyshield", "kingsshield", "banefulbunker", "burningbulwark",
  "obstruct", "maxguard", "silktrap", "wideguard", "quickguard",
]);

/** Move.retrieve_id */
export function retrieveId(name: string): string {
  const id = toId(name);
  if (id.startsWith("return")) return "return";
  if (id.startsWith("frustration")) return "frustration";
  if (id.startsWith("hiddenpower")) return "hiddenpower";
  return id;
}

/** Move.should_be_stored */
export function shouldBeStored(id: string): boolean {
  if (SPECIAL_MOVES.has(id)) return false;
  const e = moveEntry(id);
  if (!e) return false;
  if ((id.startsWith("z") && moveEntry(id.slice(1))) || "isZ" in e) return false; // is_id_z
  if (id.startsWith("max") || (e as any).isNonstandard === "Gigantamax" || e.isMax != null) return false;
  return true;
}

export class Move {
  readonly id: string;
  currentPp: number;
  isLastUsed = false;
  readonly fromTransform: boolean;
  readonly fromMimic: boolean;
  private bpOverride: number | null = null;

  constructor(id: string, opts: { rawId?: string; fromTransform?: boolean; fromMimic?: boolean } = {}) {
    this.id = id;
    this.fromTransform = !!opts.fromTransform;
    this.fromMimic = !!opts.fromMimic;
    if (id.startsWith("hiddenpower") && opts.rawId != null) {
      const digits = [...opts.rawId].filter((c) => c >= "0" && c <= "9").join("");
      this.id = [...toId(opts.rawId)].filter((c) => !(c >= "0" && c <= "9")).join("");
      if (digits) this.bpOverride = parseInt(digits, 10);
    }
    this.currentPp = this.fromTransform ? Math.min(5, this.maxPp) : this.maxPp;
  }

  get entry(): MoveEntry {
    const e = moveEntry(this.id);
    if (e) return e;
    if (this.id.startsWith("z") && MOVES[this.id.slice(1)]) return MOVES[this.id.slice(1)];
    if (this.id === "recharge" || this.id === "fight") {
      return { name: this.id, pp: 1, type: "normal", category: "Special", basePower: 0, priority: 0, target: "self", flags: {} };
    }
    throw new Error(`Unknown move: ${this.id}`);
  }

  get maxPp(): number {
    const maxPp = Math.floor((this.entry.pp * 8) / 5);
    return this.fromTransform ? Math.min(5, maxPp) : maxPp;
  }

  get basePower(): number {
    return this.bpOverride ?? this.entry.basePower ?? 0;
  }

  /** PokemonType name (upper case), as Move.type */
  get type(): string {
    return this.entry.type.toUpperCase();
  }

  get isProtectCounter(): boolean {
    return PROTECT_COUNTER_MOVES.has(this.id);
  }

  use(pressure = false, overridden = false): void {
    let dec = 1;
    if (pressure) dec += 1;
    if (overridden) dec -= 1;
    this.currentPp = Math.max(this.currentPp - dec, 0);
  }
}

/** poke_env MoveSet: base moves plus Mimic / Transform overrides. Maps keep insertion order. */
export class MoveSet {
  baseMovesOwn = new Map<string, Move>();
  mimicMoveOwn: Move | null = null;
  transformMoves: MoveSet | null = null;

  resolved(): MoveSet {
    return this.transformMoves ? this.transformMoves.resolved() : this;
  }
  get baseMoves(): Map<string, Move> {
    return this.resolved().baseMovesOwn;
  }
  get mimicMove(): Move | null {
    return this.resolved().mimicMoveOwn;
  }
  set mimicMove(m: Move | null) {
    this.resolved().mimicMoveOwn = m;
  }
  get moves(): Map<string, Move> {
    const mimic = this.mimicMove;
    if (!mimic) return this.baseMoves;
    const out = new Map<string, Move>();
    for (const [k, v] of this.baseMoves) {
      if (k === "mimic") out.set(mimic.id, mimic);
      else out.set(k, v);
    }
    return out;
  }
}
