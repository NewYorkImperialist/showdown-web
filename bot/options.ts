// search.legal_options (via poke-env SinglesEnv.get_action_mask / action_to_order) and the
// mapping from an action index to a Showdown choice ("move 2", "move 2 terastallize", "switch 3").
// Action indices: 0-5 switch to team slot i (team dict order), 6-9 move i, 22-25 move i + Tera.

import type { Battle } from "./battle.ts";
import { Move, SPECIAL_MOVES } from "./move.ts";
import type { Pokemon } from "./pokemon.ts";

export const ACTION_SPACE = 26;

/** SinglesEnv.get_action_mask (gen 9: no mega / z-move / dynamax). */
export function actionMask(b: Battle): boolean[] {
  const team = [...b.team.values()];
  const availBase = b.availableSwitches.map((p) => p.baseSpecies);
  const switchSpace = team.map((p, i) => (!b.trapped && availBase.includes(p.baseSpecies) ? i : -1)).filter((i) => i >= 0);
  let actions: number[];
  const me = b.activePokemon;
  if (b.wait) actions = [0];
  else if (!me) actions = switchSpace;
  else {
    const known = [...me.moves.values()].slice(0, 4);
    const avail = b.availableMoves.map((m) => m.id);
    let moveSpace = known.map((m, i) => (avail.includes(m.id) ? i + 6 : -1)).filter((i) => i >= 0);
    if (!moveSpace.length && b.availableMoves.length === 1 && !SPECIAL_MOVES.has(b.availableMoves[0].id)) moveSpace = [6];
    const teraSpace = b.canTera ? moveSpace.map((i) => i + 16) : [];
    if (!moveSpace.length && b.availableMoves.length === 1 && SPECIAL_MOVES.has(b.availableMoves[0].id)) moveSpace = [6];
    actions = [...switchSpace, ...moveSpace, ...teraSpace];
  }
  return Array.from({ length: ACTION_SPACE }, (_, i) => actions.includes(i));
}

export type Order = { kind: "switch"; mon: Pokemon } | { kind: "move"; move: Move; tera: boolean };

function orderMessage(o: Order): string {
  if (o.kind === "switch") return `switch ${o.mon.name}`;
  if (o.move.id === "recharge") return "move 1";
  return `move ${o.move.id}${o.tera ? " terastallize" : ""}`;
}

/** Battle.valid_orders as messages */
function validOrders(b: Battle): Set<string> {
  const out = new Set<string>();
  if (b.wait) return out;
  if (!b.trapped) for (const m of b.availableSwitches) out.add(orderMessage({ kind: "switch", mon: m }));
  if (!b.activePokemon || b.forceSwitch) return out;
  for (const m of b.availableMoves) out.add(orderMessage({ kind: "move", move: m, tera: false }));
  if (b.canTera) for (const m of b.availableMoves) out.add(orderMessage({ kind: "move", move: m, tera: true }));
  return out;
}

/** SinglesEnv.action_to_order(strict=False) without the random fallback: null if invalid. */
export function actionToOrder(b: Battle, action: number): Order | null {
  let order: Order;
  if (action < 6) {
    const mon = [...b.team.values()][action];
    if (!mon) return null;
    order = { kind: "switch", mon };
  } else {
    const me = b.activePokemon;
    if (!me) return null;
    const avail = b.availableMoves.map((m) => m.id);
    const known = [...me.moves.values()].slice(0, 4);
    const knownIds = known.map((m) => m.id);
    const mvs = avail.length === 1 && !knownIds.includes(avail[0]) ? b.availableMoves : known;
    const i = (action - 6) % 4;
    if (i >= mvs.length) return null;
    order = { kind: "move", move: mvs[i], tera: action >= 22 && action < 26 };
  }
  return validOrders(b).has(orderMessage(order)) ? order : null;
}

/** search.legal_options: engine option name -> action index. */
export function legalOptions(b: Battle): Map<string, number> {
  const options = new Map<string, number>();
  const mask = actionMask(b);
  for (let a = 0; a < ACTION_SPACE; a++) {
    if (!mask[a]) continue;
    const o = actionToOrder(b, a);
    // poke-env falls back to a random order here; it never happens in practice.
    if (!o) continue;
    const name = o.kind === "switch" ? `switch ${o.mon.species}` : o.move.id + (o.tera ? "-tera" : "");
    if (!options.has(name)) options.set(name, a);
  }
  return options;
}

/** Showdown choice for an order, by position in the current request ("move 2", "switch 4"). */
export function orderToChoice(b: Battle, o: Order): string {
  const req = b.lastRequest ?? {};
  if (o.kind === "switch") {
    const ident = b.identOf(o.mon);
    const idx = (req.side?.pokemon ?? []).findIndex((p: any) => p.ident === ident);
    return idx >= 0 ? `switch ${idx + 1}` : `switch ${o.mon.name}`;
  }
  if (o.move.id === "recharge") return "move 1";
  const moves: any[] = req.active?.[0]?.moves ?? [];
  let idx = moves.findIndex((m) => m.id === o.move.id);
  if (idx < 0 && moves.length === 1) idx = 0; // e.g. struggle / a locked move under another id
  const base = idx >= 0 ? `move ${idx + 1}` : `move ${o.move.id}`;
  return base + (o.tera ? " terastallize" : "");
}

export function actionToChoice(b: Battle, action: number): string | null {
  const o = actionToOrder(b, action);
  return o ? orderToChoice(b, o) : null;
}
