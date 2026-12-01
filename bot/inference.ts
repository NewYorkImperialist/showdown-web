// The parts of showdown_rl/inference.py that change the search state in "stats" mode: deduced
// items. Heavy-Duty Boots from Stealth Rock damage (or its absence), Choice Scarf from move order,
// and weather rocks from weather lasting past 5 turns. Runs before poke-env parses each line.
// ("not" sets and reverse damage checks only matter in "gen" mode and are not ported.)

import type { Battle } from "./battle.ts";
import { move as moveEntry, species as dexSpecies } from "./dex.ts";
import type { Pokemon } from "./pokemon.ts";
import { toId } from "./util.ts";

const SPEED_ABILITIES = new Set([
  "swiftswim", "chlorophyll", "sandrush", "slushrush", "surgesurfer", "unburden", "quickfeet",
  "protosynthesis", "quarkdrive", "quickdraw", "stall", "prankster", "galewings", "triage",
  "myceliummight", "slowstart", "speedboost",
]);
const ROCKS: Record<string, string> = {
  raindance: "damprock", sunnyday: "heatrock", sandstorm: "smoothrock", snowscape: "icyrock", snow: "icyrock",
};
const SPEED_ITEMS = new Set(["choicescarf", "ironball", "laggingtail", "quickclaw", "custapberry"]);
const SKIP_SPECIES = new Set([
  "ditto", "shedinja", "zoroark", "zoroarkhisui", "terapagos", "terapagosterastal", "meloetta",
  "meloettapirouette", "zorua", "zoruahisui", "minior", "miniormeteor", "eiscue", "eiscuenoice", "aegislash",
  "aegislashblade", "palafin", "palafinhero", "morpeko", "morpekohangry", "darmanitan", "darmanitanzen",
  "darmanitangalar", "darmanitangalarzen", "ogerpon", "ogerponwellspring", "ogerponhearthflame",
  "ogerponcornerstone",
]);

/** 'p2a: Zangoose' -> 'p2: Zangoose' */
function ident(position: string): string {
  const i = position.indexOf(": ");
  const role = i < 0 ? position : position.slice(0, i);
  const name = i < 0 ? "" : position.slice(i + 2);
  return `${role.slice(0, 2)}: ${name}`;
}

function boostMul(stage: number): number {
  return stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage);
}

function speedOf(mon: Pokemon, tailwind: boolean, baseOnly: boolean): number | null {
  let stat: number;
  if (baseOnly) {
    const base = dexSpecies(mon.species)?.baseStats?.spe;
    if (base == null || !mon.level) return null;
    stat = Math.floor(((2 * base + 31 + 21) * mon.level) / 100) + 5;
  } else {
    const s = mon.stats?.spe;
    if (!s) return null;
    stat = s;
  }
  const speed = stat * boostMul(mon.boosts.spe ?? 0) * (tailwind ? 2 : 1);
  return speed * (mon.status === "PAR" ? 0.5 : 1);
}

function speedOk(mon: Pokemon, ours: boolean): boolean {
  if (SKIP_SPECIES.has(mon.species)) return false;
  if (ours) return !SPEED_ABILITIES.has(toId(mon.ability ?? "")) && !SPEED_ITEMS.has(toId(mon.item ?? ""));
  if (mon.ability) return !SPEED_ABILITIES.has(toId(mon.ability));
  const possible = Object.values(dexSpecies(mon.species)?.abilities ?? {});
  return !possible.some((a) => SPEED_ABILITIES.has(toId(a)));
}

function plainAttack(move: string): boolean {
  const d = moveEntry(move);
  return (d?.priority ?? 0) === 0 && d?.category != null && d.category !== "Status" && move !== "grassyglide";
}

interface Snap {
  first: string;
  mine: number;
  theirs: number;
  foe: string | null;
}

export class Inference {
  /** ident -> deduced item */
  items = new Map<string, string>();
  private pending = new Map<string, true>(); // waiting for Stealth Rock damage
  private weather: { setter?: string | null; upkeeps?: number } = {};
  private lastMover: string | null = null;
  private order: { seen?: boolean; snap?: Snap | null; void?: boolean } = {};

  /** inference.facts(battle, ident)["item"] */
  item(identKey: string): string | null {
    return this.items.get(identKey) ?? null;
  }

  private orderSnapshot(b: Battle, firstRole: string, move: string): Snap | null {
    if (b.fields.has("TRICK_ROOM") || !plainAttack(move)) return null;
    const me = b.activePokemon, foe = b.opponentActivePokemon;
    if (!me || !foe || !speedOk(me, true) || !speedOk(foe, false)) return null;
    const mine = speedOf(me, b.sideConditions.has("TAILWIND"), false);
    const theirs = speedOf(foe, b.opponentSideConditions.has("TAILWIND"), true);
    if (mine == null || theirs == null) return null;
    let foeIdent: string | null = null;
    for (const [k, m] of b.opponentTeam) if (m === foe) { foeIdent = k; break; }
    return { first: firstRole, mine, theirs, foe: foeIdent };
  }

  private orderResult(snap: Snap, foeFirst: boolean): void {
    const { mine, theirs } = snap;
    if (foeFirst && theirs < mine && mine <= theirs * 1.5 && mine !== theirs * 1.5) {
      this.items.set(snap.foe as string, "choicescarf");
    }
  }

  track(b: Battle, msg: string[]): void {
    if (msg.length < 3) return;
    const kind = msg[1];
    if (kind === "switch" || kind === "drag" || kind === "replace") {
      const id = ident(msg[2]);
      const role = id.slice(0, 2);
      const conditions = b.playerRole === role ? b.sideConditions : b.opponentSideConditions;
      if (kind !== "replace" && conditions.has("STEALTH_ROCK")) this.pending.set(id, true);
      return;
    }
    if (kind === "-damage" && msg.length > 4 && msg.slice(4).join(" ").includes("Stealth Rock")) {
      this.pending.delete(ident(msg[2])); // took the damage: not Boots ("not" set unused in stats mode)
      return;
    }
    if (["move", "turn", "faint", "-heal", "-damage"].includes(kind) && this.pending.size) {
      const done = [...this.pending.keys()].filter((k) => !(kind === "-damage" && ident(msg[2]) === k));
      for (const id of done) {
        this.pending.delete(id);
        const mon = b.opponentTeam.get(id) ?? b.team.get(id);
        if (mon && toId(mon.ability ?? "") !== "magicguard") this.items.set(id, "heavydutyboots");
      }
    }
    if (kind === "-weather") {
      const name = toId(msg[2]);
      const tags = msg.slice(3).join(" ");
      if (name in ROCKS && tags.includes("[upkeep]")) {
        this.weather.upkeeps = (this.weather.upkeeps ?? 0) + 1;
        if (this.weather.upkeeps >= 5 && this.weather.setter) this.items.set(this.weather.setter, ROCKS[name]);
      } else if (name in ROCKS) {
        const of = msg.slice(3).find((x) => x.startsWith("[of] "));
        const setter = of ? ident(of.slice(5)) : this.lastMover;
        this.weather = { setter, upkeeps: 0 };
      } else {
        this.weather = {};
      }
    }
    if (kind === "move") this.lastMover = ident(msg[2]);
    if (kind === "turn") this.order = {};
    else if (kind === "-activate" && ["Quick Claw", "Quick Draw", "Custap"].some((x) => msg.slice(3).join(" ").includes(x))) {
      this.order.void = true;
    }
    if (kind === "move" && msg.length > 3 && !msg.slice(4).some((p) => p.startsWith("[from]"))) {
      const id = ident(msg[2]);
      const move = toId(msg[3]);
      const role = b.playerRole;
      const foeRole = role === "p1" ? "p2" : "p1";
      if (role && !this.order.void) {
        if (!("snap" in this.order) && !("seen" in this.order)) {
          this.order.seen = true;
          this.order.snap = this.orderSnapshot(b, id.slice(0, 2), move);
        } else if (this.order.snap && id.slice(0, 2) !== this.order.snap.first) {
          const snap = this.order.snap;
          delete this.order.snap;
          const foeIdent = id.slice(0, 2) === foeRole ? id : null;
          if (plainAttack(move) && snap.foe && (foeIdent == null || foeIdent === snap.foe)) {
            this.orderResult(snap, snap.first === foeRole);
          }
        }
      }
    }
  }
}
