// poke-env's GenData(9) view of the Pokedex and move data, built from @pkmn/dex's raw gen 9 tables
// (the same Showdown data files poke-env ships). Mirrors GenData.load_pokedex: cosmetic formes
// point at their base entry and base species get baseSpecies = their id.

import { toId } from "./util.ts";
// @pkmn/dex's raw gen 9 tables, exported by bot/gen-dex.ts (keeps other generations out of the bundle).
import DEX9 from "./data/dex9.json" with { type: "json" };

export interface SpeciesEntry {
  name: string;
  types: string[];
  baseStats: Record<string, number>;
  weightkg: number;
  abilities: Record<string, string>;
  forme?: string;
  baseSpecies: string;
  battleOnly?: string | string[];
  changesFrom?: string;
}

export interface MoveEntry {
  name: string;
  pp: number;
  priority: number;
  category: string;
  basePower: number;
  type: string;
  target: string;
  flags: Record<string, number>;
  isZ?: unknown;
  isMax?: unknown;
}

const raw = DEX9 as unknown as {
  Species: Record<string, any>;
  Moves: Record<string, any>;
};

function buildPokedex(): Record<string, SpeciesEntry> {
  const dex: Record<string, any> = {};
  for (const [id, e] of Object.entries(raw.Species)) dex[id] = { ...e };
  const other: Record<string, any> = {};
  for (const value of Object.values(dex)) {
    for (const f of value.cosmeticFormes ?? []) other[toId(f)] = value;
  }
  for (const name of Object.keys(dex)) {
    if (name.startsWith("pikachu") && name !== "pikachu" && name !== "pikachugmax" && dex.pikachugmax) {
      other[name + "gmax"] = dex.pikachugmax;
    }
  }
  Object.assign(dex, other);
  for (const [name, value] of Object.entries(dex)) {
    if (!("baseSpecies" in value)) value.baseSpecies = toId(name);
  }
  return dex;
}

export const POKEDEX: Record<string, SpeciesEntry> = buildPokedex();
export const MOVES: Record<string, MoveEntry> = raw.Moves as Record<string, MoveEntry>;

export function species(id: string): SpeciesEntry | undefined {
  return Object.prototype.hasOwnProperty.call(POKEDEX, id) ? POKEDEX[id] : undefined;
}

export function move(id: string): MoveEntry | undefined {
  return Object.prototype.hasOwnProperty.call(MOVES, id) ? MOVES[id] : undefined;
}
