// Port of the parts of poke_env 0.16.1's Player._handle_battle_message, AbstractBattle.parse_message
// and Battle (singles) that the search bot reads. Feed every protocol line the player receives,
// in order, to `feedLine`. The bot's two parse_message wrappers (inference._track, then
// encoder_v4._track) run before each parsed line, as in Python.

import { move as moveEntry } from "./dex.ts";
import { History } from "./history.ts";
import { Inference } from "./inference.ts";
import { Move, retrieveId } from "./move.ts";
import { Pokemon, typeFromName } from "./pokemon.ts";
import { toId } from "./util.ts";

const BATTLE_IGNORE = new Set([
  "-anim", "-block", "-burst", "-center", "-combine", "-crit", "-fail", "-fieldactivate", "-hint", "-hitcount",
  "-miss", "-notarget", "-nothing", "-ohko", "-resisted", "-supereffective", "-waiting", "-zbroken", "J", "L",
  "askreg", "badge", "c", "chat", "crit", "debug", "deinit", "gametype", "hidelines", "html", "immune",
  "inactiveoff", "init", "j", "join", "l", "leave", "n", "name", "rated", "resisted", "sentchoice", "split",
  "supereffective", "teampreview", "upkeep", "uhtml", "zbroken", "",
]);
const PLAYER_IGNORE = new Set(["t:", "expire", "uhtmlchange", "tempnotify", "tempnotifyoff"]);
const STACKABLE = new Set(["SPIKES", "TOXIC_SPIKES"]);
const SIDE_CONDITIONS = new Set([
  "AURORA_VEIL", "CRAFTY_SHIELD", "FIRE_PLEDGE", "G_MAX_CANNONADE", "G_MAX_STEELSURGE", "G_MAX_VINE_LASH",
  "G_MAX_VOLCALITH", "G_MAX_WILDFIRE", "GRASS_PLEDGE", "LIGHT_SCREEN", "LUCKY_CHANT", "MATBLOCK", "MIST",
  "QUICK_GUARD", "REFLECT", "SAFEGUARD", "SPIKES", "STEALTH_ROCK", "STICKY_WEB", "TAILWIND", "TOXIC_SPIKES",
  "WATER_PLEDGE", "WIDE_GUARD",
]);
const WEATHERS: Record<string, string> = {
  DESOLATELAND: "DESOLATELAND", DELTASTREAM: "DELTASTREAM", HAIL: "HAIL", PRIMORDIALSEA: "PRIMORDIALSEA",
  RAINDANCE: "RAINDANCE", SANDSTORM: "SANDSTORM", SNOWSCAPE: "SNOWSCAPE", SNOW: "SNOWSCAPE", SUNNYDAY: "SUNNYDAY",
};
const FIELDS = new Set([
  "ELECTRIC_TERRAIN", "FAIRY_LOCK", "GRASSY_TERRAIN", "GRAVITY", "HEAL_BLOCK", "MAGIC_ROOM", "MISTY_TERRAIN",
  "MUD_SPORT", "MUD_SPOT", "NEUTRALIZING_GAS", "PSYCHIC_TERRAIN", "TRICK_ROOM", "WATER_SPORT", "WONDER_ROOM",
]);
const PRESSURE_TARGETS = new Set(["all", "allAdjacent", "allAdjacentFoes", "any", "normal", "randomNormal", "scripted"]);

/** SideCondition.from_showdown_message */
export function sideConditionFromMessage(message: string): string {
  const m = message.replaceAll("move: ", "").replaceAll(" ", "_").replaceAll("-", "_").toUpperCase();
  return SIDE_CONDITIONS.has(m) ? m : "UNKNOWN";
}
/** Weather.from_showdown_message */
export function weatherFromMessage(message: string): string {
  const m = message.replaceAll("move: ", "").replaceAll(" ", "_").replaceAll("-", "_").toUpperCase();
  return WEATHERS[m] ?? "UNKNOWN";
}
/** Field.from_showdown_message */
export function fieldFromMessage(message: string): string {
  let m = message.replaceAll("ability: ", "").replaceAll("move: ", "").replaceAll(" ", "_");
  if (m.endsWith("terrain") && !m.endsWith("_terrain")) m = m.replaceAll("terrain", "_terrain");
  m = m.toUpperCase();
  return FIELDS.has(m) ? m : "UNKNOWN";
}

export class Battle {
  readonly username: string;
  playerRole: string | null = null;
  turn = 0;
  team = new Map<string, Pokemon>();
  opponentTeamOwn = new Map<string, Pokemon>();
  teamSize: Record<string, number> = {};
  weather = new Map<string, number>();
  fields = new Map<string, number>();
  sideConditions = new Map<string, number>();
  opponentSideConditions = new Map<string, number>();
  lastRequest: any = {};
  wait = false;
  forceSwitch = false;
  trapped = false;
  canTera = false;
  reviving = false;
  teampreview = false;
  availableMoves: Move[] = [];
  availableSwitches: Pokemon[] = [];
  finished = false;
  won: boolean | null = null;
  usedTera = false;
  opponentUsedTera = false;
  /** Lines whose parsing threw (poke-env would have raised); kept for diagnostics. */
  errors: string[] = [];

  readonly history = new History();
  readonly inference = new Inference();

  constructor(username: string) {
    this.username = username;
  }

  // ---- Player._handle_battle_message (one line) --------------------------------------------
  /** Feeds one protocol line ("|move|p1a: ..."). Returns true when it was a request line. */
  feedLine(line: string): boolean {
    const msg = line.split("|");
    if (msg.length <= 1) return false;
    const kind = msg[1];
    try {
      if (kind === "") this.parseMessage(msg);
      else if (PLAYER_IGNORE.has(kind)) { /* ignored by Player */ }
      else if (kind === "request") {
        const body = msg.slice(2).join("|");
        if (body) this.parseRequest(JSON.parse(body));
        return true;
      } else if (kind === "showteam" || kind === "error" || kind === "bigerror") { /* not used */ }
      else if (kind === "win" || kind === "tie") {
        this.finished = true;
        this.won = kind === "win" ? msg[2] === this.username : null;
      } else this.parseMessage(msg);
    } catch (e) {
      this.errors.push(`${line}: ${(e as Error).message}`);
    }
    return false;
  }

  /** AbstractBattle.parse_message wrapped by inference._track and encoder_v4._track. */
  parseMessage(msg: string[]): void {
    try {
      this.inference.track(this, msg);
    } catch { /* best effort, as in Python */ }
    try {
      this.history.track(msg);
    } catch { /* best effort */ }
    this.parse(msg);
  }

  // ---- properties ----
  get opponentRole(): string | null {
    return this.playerRole === "p1" ? "p2" : this.playerRole === "p2" ? "p1" : null;
  }
  get opponentTeam(): Map<string, Pokemon> {
    return this.opponentTeamOwn; // no team preview in random battles
  }
  get activePokemon(): Pokemon | null {
    for (const m of this.team.values()) if (m.active) return m;
    return null;
  }
  get opponentActivePokemon(): Pokemon | null {
    for (const m of this.opponentTeam.values()) if (m.active) return m;
    return null;
  }
  /** Key of `mon` in either team dict (poke-env identifier, e.g. "p2: Zangoose"). */
  identOf(mon: Pokemon): string | null {
    for (const team of [this.team, this.opponentTeam]) for (const [k, v] of team) if (v === mon) return k;
    return null;
  }

  // ---- AbstractBattle.get_pokemon --------------------------------------------------------
  getPokemon(identifier: string, forceSelfTeam = false, details = "", request?: any): Pokemon {
    if (identifier[3] !== " ") {
      identifier = identifier.slice(0, 2) + identifier.slice(3);
      if (identifier.slice(0, 2) === this.playerRole && this.team.has(identifier)) {
        const believed = this.activePokemon;
        if (believed != null) {
          const mon = this.team.get(identifier)!;
          if (believed === mon) return believed;
          if (mon.abilityOwn === "illusion") return mon;
          if (believed.abilityOwn === "illusion") return believed;
        }
      }
    }
    if (this.team.has(identifier)) return this.team.get(identifier)!;
    if (this.opponentTeamOwn.has(identifier)) return this.opponentTeamOwn.get(identifier)!;

    const role = identifier.slice(0, 2);
    const name = identifier.slice(3).trim();
    const ours = role === this.playerRole || forceSelfTeam;
    let team = ours ? this.team : this.opponentTeamOwn;
    const nameDet = details.split(", ")[0];
    const matches = [...team.values()].map((p, i) => [p, i] as const).filter(([p]) => p.identifiesAs(nameDet));
    if (!team.has(identifier) && matches.length) {
      const i = matches[0][1];
      const items = [...team.entries()];
      items[i] = [identifier, items[i][1]];
      items[i][1].name = identifier.slice(4);
      team = new Map(items);
      if (ours) this.team = team; else this.opponentTeamOwn = team;
    }
    if (team.has(identifier)) return team.get(identifier)!;

    let mon: Pokemon;
    if (request) mon = new Pokemon({ request, name });
    else if (details) mon = new Pokemon({ details, name });
    else mon = new Pokemon({ species: identifier.slice(4), name });
    team.set(identifier, mon);
    return mon;
  }

  // ---- AbstractBattle.parse_message ----------------------------------------------------
  private parse(split: string[]): void {
    let event = split.slice();
    const kind = event[1];
    if (BATTLE_IGNORE.has(kind)) return;
    switch (kind) {
      case "drag":
      case "switch":
        this.switch(event[2], event[3], event[4]);
        return;
      case "-damage":
        this.getPokemon(event[2]).setHpStatus(event[3]);
        this.checkDamageItem(event);
        this.checkDamageAbility(event);
        return;
      case "move":
        this.parseMove(event);
        return;
      case "cant":
        this.getPokemon(event[2]).cantMove();
        return;
      case "turn":
        this.endTurn(parseInt(event[2], 10));
        return;
      case "-heal":
        this.getPokemon(event[2]).setHpStatus(event[3]);
        this.checkHealAbility(event);
        this.checkHealItem(event);
        return;
      case "-boost":
        this.getPokemon(event[2]).boost(event[3], parseInt(event[4], 10));
        return;
      case "-unboost":
        this.getPokemon(event[2]).boost(event[3], -parseInt(event[4], 10));
        return;
      case "-weather":
        if (event[2] === "none") this.weather = new Map();
        else this.weather = new Map([[weatherFromMessage(event[2]), this.turn]]);
        return;
      case "faint":
        this.getPokemon(event[2]).faint();
        return;
      case "-ability": {
        const mon = this.getPokemon(event[2]);
        const cause = event[3];
        if (mon.baseSpecies.includes("calyrex") && ["As One", "Unnerve", "Chilling Neigh", "Grim Neigh"].includes(cause)) return;
        if ((event.length > 4 && event[4].startsWith("[from] ability: Trace")) || (event.length > 5 && event[5].startsWith("[from] ability: Trace"))) {
          if (mon.ability !== "trace") {
            if (mon.temporaryAbility != null) mon.temporaryAbility = null;
            else if (mon.ability != null) mon.abilityOwn = null;
            mon.ability = "trace";
          }
          mon.ability = cause;
        } else if (cause === "Neutralizing Gas") this.fieldStart(cause);
        else mon.ability = cause;
        return;
      }
      case "-start": {
        const mon = this.getPokemon(event[2]);
        const effect = event[3];
        if (effect === "typechange") {
          let types: string;
          if (event.length > 5 && event[5].startsWith("[of] ")) types = this.getPokemon(event[5].slice(5)).types.join("/");
          else types = event[4];
          mon.startEffect(effect, types);
        } else {
          if (effect === "Mimic") mon.movesSet.mimicMove = new Move(retrieveId(event[4]), { fromMimic: true });
          mon.startEffect(effect);
        }
        return;
      }
      case "-activate":
        this.parseActivate(event);
        return;
      case "-status":
        this.getPokemon(event[2]).status = statusName(event[3]);
        return;
      case "rule":
        return;
      case "-clearallboost":
        this.activePokemon?.clearBoosts();
        this.opponentActivePokemon?.clearBoosts();
        return;
      case "-clearboost":
        this.getPokemon(event[2]).clearBoosts();
        return;
      case "-clearnegativeboost":
        this.getPokemon(event[2]).clearNegativeBoosts();
        return;
      case "-clearpositiveboost":
        this.getPokemon(event[2]).clearPositiveBoosts();
        return;
      case "-copyboost": {
        const source = this.getPokemon(event[2]);
        const target = this.getPokemon(event[3]);
        target.boosts = { ...source.boosts };
        return;
      }
      case "-curestatus":
        this.getPokemon(event[2]).cureStatus(event[3]);
        return;
      case "-cureteam": {
        const team = event[2].slice(0, 2) === this.playerRole ? this.team : this.opponentTeamOwn;
        for (const m of team.values()) m.cureStatus();
        return;
      }
      case "-end":
        if (event[3] === "ability: Neutralizing Gas") this.fieldEnd(event[3]);
        else this.getPokemon(event[2]).endEffect(event[3]);
        return;
      case "-endability":
        this.getPokemon(event[2]).temporaryAbility = null;
        return;
      case "-enditem":
        this.getPokemon(event[2]).endItem(event[3]);
        return;
      case "-fieldend":
        this.fieldEnd(event[2]);
        return;
      case "-fieldstart":
        this.fieldStart(event[2]);
        return;
      case "-formechange":
      case "detailschange":
        this.getPokemon(event[2]).formeChange(event[3]);
        return;
      case "-invertboost": {
        const mon = this.getPokemon(event[2]);
        for (const k of Object.keys(mon.boosts) as (keyof typeof mon.boosts)[]) mon.boosts[k] = -mon.boosts[k];
        return;
      }
      case "-item":
        this.parseItem(event);
        return;
      case "-mustrecharge":
        this.getPokemon(event[2]).mustRecharge = true;
        return;
      case "-prepare":
        if (event.length >= 5 && event[4] !== "[premajor]" && event[4] && toId(event[3]) === "skydrop") {
          this.getPokemon(event[4]).startEffect("Sky Drop");
        }
        return;
      case "-setboost":
        this.getPokemon(event[2]).setBoost(event[3], parseInt(event[4], 10));
        return;
      case "-sethp":
        this.getPokemon(event[2]).setHpStatus(event[3]);
        return;
      case "-sideend": {
        const conditions = event[2].slice(0, 2) === this.playerRole ? this.sideConditions : this.opponentSideConditions;
        const c = sideConditionFromMessage(event[3]);
        if (c !== "UNKNOWN") conditions.delete(c);
        return;
      }
      case "-sidestart": {
        const conditions = event[2].slice(0, 2) === this.playerRole ? this.sideConditions : this.opponentSideConditions;
        const c = sideConditionFromMessage(event[3]);
        if (STACKABLE.has(c)) conditions.set(c, (conditions.get(c) ?? 0) + 1);
        else if (!conditions.has(c)) conditions.set(c, this.turn);
        return;
      }
      case "-singleturn":
      case "-singlemove":
        this.getPokemon(event[2]).startEffect(event[3].replaceAll("move: ", ""));
        return;
      case "-swapboost": {
        const a = this.getPokemon(event[2]).boosts as Record<string, number>;
        const b = this.getPokemon(event[3]).boosts as Record<string, number>;
        const stats = event[4] ?? "";
        const list = stats.includes("[from]") ? ["accuracy", "atk", "def", "evasion", "spa", "spd", "spe"] : stats.split(", ");
        for (const s of list) [a[s], b[s]] = [b[s], a[s]];
        return;
      }
      case "-transform": {
        const mon = this.getPokemon(event[2]);
        if (event.length > 4 && event[4] === "[from] ability: Imposter") {
          mon.addMove("transform");
          mon.ability = "imposter";
        }
        mon.transform(this.getPokemon(event[3]));
        return;
      }
      case "player":
        this.parsePlayer(event);
        return;
      case "replace":
        this.endIllusion(event[2], event[3]);
        return;
      case "swap":
        return;
      case "teamsize":
        this.teamSize[event[2]] = parseInt(event[3], 10);
        return;
      case "-immune":
        if (event.length === 4 && event[3].startsWith("[from] ability:")) {
          this.getPokemon(event[2]).ability = event[3].replace("[from] ability:", "");
        }
        return;
      case "-swapsideconditions":
        [this.sideConditions, this.opponentSideConditions] = [this.opponentSideConditions, this.sideConditions];
        return;
      case "-terastallize": {
        const mon = this.getPokemon(event[2]);
        mon.terastallize(event[3]);
        if ([...this.team.values()].includes(mon)) this.usedTera = true;
        else if ([...this.opponentTeam.values()].includes(mon)) this.opponentUsedTera = true;
        return;
      }
      default:
        // gen, tier, title, start, clearpoke, inactive, raw, poke, message, -message, -mega, -primal,
        // -zpower and others: nothing the search reads. (poke-env raises on unknown events.)
        return;
    }
  }

  private parsePlayer(event: string[]): void {
    let player: string, username: string;
    if (event.length === 6 || event.length === 5) [player, username] = [event[2], event[3]];
    else return;
    if (username === this.username) this.playerRole = player;
    else this.playerRole = player === "p2" ? "p1" : "p2";
  }

  private parseMove(event: string[]): void {
    let pokemon = event[2];
    let mon = this.getPokemon(pokemon);
    let use = !mon.dancing;
    let failed = false;
    let reveal = !mon.dancing;
    let overridden: string | null = null;
    let spread = false;
    mon.dancing = false;
    const last = () => event[event.length - 1];

    for (const suffix of ["[miss]", "[still]", "[notarget]"]) {
      if (last() === suffix) {
        event = event.slice(0, -1);
        failed = true;
      }
    }
    if (last() === "[notarget]") event = event.slice(0, -1);
    while (last().startsWith("[spread]")) {
      spread = true;
      event = event.slice(0, -1);
    }
    while (last() === "[still]") event = event.slice(0, -1);
    if (["[from] lockedmove", "[from]lockedmove", "[from] Sky Attack"].includes(last())) {
      use = false;
      reveal = false;
      event = event.slice(0, -1);
    }
    if (["[from] Pursuit", "[from]Pursuit", "[zeffect]"].includes(last())) event = event.slice(0, -1);
    if (last() === "[from] Sleep Talk") event[event.length - 1] = "[from] move: Sleep Talk";
    if (last().startsWith("[anim]")) event = event.slice(0, -1);
    if (last().startsWith("[from] move: ") || last().startsWith("[from]move: ")) {
      const parts = event.pop()!.split(": ");
      overridden = parts[parts.length - 1];
      if (overridden === "Sleep Talk") { /* keep */ }
      else if (["Copycat", "Metronome", "Nature Power", "Round"].includes(overridden)) reveal = false;
      else if (["Grass Pledge", "Water Pledge", "Fire Pledge"].includes(overridden)) overridden = null;
    }
    if (last() === "null") event = event.slice(0, -1);
    if (last().startsWith("[from] ability: ") || last().startsWith("[from]ability: ")) {
      const parts = event.pop()!.split(": ");
      const ability = parts[parts.length - 1];
      this.getPokemon(event[2]).ability = ability;
      if (ability === "Magic Bounce") {
        use = false;
        reveal = false;
      } else if (ability === "Dancer") return;
    }
    if (last() === "[from] Magic Coat" || last() === "[from] Mirror Move") {
      use = false;
      reveal = false;
      event = event.slice(0, -1);
    }

    let moveName: string;
    let target: string | null = null;
    if (event.length === 4) [pokemon, moveName] = [event[2], event[3]];
    else [pokemon, moveName, target] = [event[2], event[3], event[4] ?? null];
    if (target != null && target !== "" && !/^p[12][ab]?: /.test(target) && !/^p[12][ab]:/.test(target)) target = null; // poke-env would crash

    if (moveName.toUpperCase().trim() === "MINIMIZE") this.getPokemon(pokemon).startEffect("MINIMIZE");
    if (spread || target === "") target = null;
    const pressure = this.pressureOn(pokemon, moveName, target);
    mon = this.getPokemon(pokemon);
    if (overridden) {
      mon.moved(moveName, failed, false, reveal);
      const o = mon.moves.get(retrieveId(overridden));
      if (!o) throw new Error(`overridden move ${overridden} not known`); // KeyError in poke-env
      o.use(pressure, true);
    } else if (!failed && ["Sleep Talk", "Copycat", "Metronome", "Nature Power"].includes(moveName)) {
      mon.moved(moveName, failed, use, reveal);
    } else {
      mon.moved(moveName, failed, use, reveal, pressure);
    }
  }

  private pressureOn(pokemon: string, moveName: string, targetStr: string | null): boolean {
    const id = retrieveId(moveName);
    const data = moveEntry(id);
    if (!data) return false;
    let target: Pokemon | null;
    if (data.target !== "all" && targetStr != null) target = this.getPokemon(targetStr);
    else if (this.playerRole === pokemon.slice(0, 2)) target = this.opponentActivePokemon;
    else target = this.activePokemon;
    if (!target) return false;
    return target.ability === "pressure" && !target.fainted && (PRESSURE_TARGETS.has(data.target) || "mustpressure" in (data.flags ?? {}));
  }

  private parseActivate(event: string[]): void {
    const [target, effect] = [event[2], event[3]];
    if (target && effect.replace("move: ", "") === "Skill Swap") {
      if (event.length > 4) {
        const clean = (a: string) => a.replace("[ability] ", "").replace("[ability2] ", "");
        if (event[event.length - 1].startsWith("[of] ")) {
          const targetMon = this.getPokemon(target);
          const actor = this.getPokemon(event[event.length - 1].replace("[of] ", ""));
          const abilities = event.slice(4, -1).map(clean).filter((a) => a);
          if (abilities.length >= 2) {
            targetMon.startEffect(effect, abilities.slice(0, 2));
            actor.temporaryAbility = abilities[1];
          } else if (targetMon.ability != null && actor.ability != null) {
            const t = targetMon.ability;
            targetMon.temporaryAbility = actor.ability;
            actor.temporaryAbility = t;
          }
        } else {
          const actor = this.getPokemon(event[4]);
          const abilities = event.slice(5).map(clean).filter((a) => a);
          if (abilities.length >= 2) {
            this.getPokemon(target).startEffect(effect, abilities.slice(0, 2));
            actor.temporaryAbility = abilities[1];
          }
        }
      }
    } else if (effect === "ability: Dancer") {
      this.getPokemon(target).dancing = true;
    } else if (effect === "ability: Mummy") {
      const t = event[5].includes("[of] ") ? event[5].replace("[of] ", "") : event[4];
      this.getPokemon(t).temporaryAbility = "mummy";
    } else if (effect === "ability: Wandering Spirit") {
      this.getPokemon(event[2]).temporaryAbility = event[4];
      this.getPokemon(event[6].replace("[of] ", "")).temporaryAbility = "wanderingspirit";
    } else if (effect === "ability: Symbiosis") {
      this.getPokemon(event[5].replace("[of] ", "")).item = toId(event[4].replace("[item] ", ""));
      this.getPokemon(target).item = null;
    } else if (effect === "item: Leppa Berry") {
      const mv = this.getPokemon(target).moves.get(toId(event[4]));
      if (!mv) throw new Error("leppa: move not known");
      mv.currentPp = Math.min(mv.currentPp + 10, mv.maxPp);
    } else if (effect === "move: Mimic") {
      this.getPokemon(target).movesSet.mimicMove = new Move(retrieveId(event[4]), { fromMimic: true });
    } else if (effect === "move: Trick") {
      const mon = this.getPokemon(target);
      const mon2 = this.getPokemon(event[4].replace("[of] ", ""));
      [mon.item, mon2.item] = [mon2.item, mon.item];
    } else if (target !== "") {
      this.getPokemon(target).startEffect(effect);
    }
  }

  private parseItem(event: string[]): void {
    if (event.length === 6) {
      const [item, cause] = [event[3], event[4]];
      if (cause === "[from] ability: Frisk") {
        const mon = this.getPokemon(event[5].split("[of] ").pop()!);
        if (mon === this.activePokemon) { const o = this.opponentActivePokemon; if (o) o.item = toId(item); }
        else if (mon === this.opponentActivePokemon) { const a = this.activePokemon; if (a) a.item = toId(item); }
        mon.ability = "frisk";
      } else if (cause === "[from] ability: Pickpocket" || cause === "[from] ability: Magician") {
        const thief = this.getPokemon(event[2]);
        thief.item = toId(item);
        thief.ability = cause === "[from] ability: Pickpocket" ? "pickpocket" : "magician";
        this.getPokemon(event[5].replace("[of] ", "")).item = null;
      } else if (cause === "[from] move: Thief" || cause === "[from] move: Covet") {
        this.getPokemon(event[2]).item = toId(item);
        this.getPokemon(event[5].replace("[of] ", "")).item = null;
      } else {
        throw new Error(`Unhandled item message`);
      }
    } else {
      const mon = this.getPokemon(event[2]);
      if (event.length > 4 && ["[from] ability: Magician", "[from] move: Switcheroo", "[from] move: Trick"].includes(event[4])) {
        if (mon.item === "unknown_item") mon.item = toId(event[3]);
        return;
      }
      mon.item = toId(event[3]);
    }
  }

  private checkDamageItem(m: string[]): void {
    if (m.length === 6 && m[4].startsWith("[from] item:") && m[5].startsWith("[of]")) {
      this.getPokemon(m[5].split("[of]").pop()!.trim()).item = toId(m[4].split("item:").pop()!);
    } else if (m.length === 5 && m[4].startsWith("[from] item:")) {
      this.getPokemon(m[2]).item = toId(m[4].split("item:").pop()!);
    }
  }
  private checkDamageAbility(m: string[]): void {
    if (m.length === 6 && m[4].startsWith("[from] ability:") && m[5].startsWith("[of]")) {
      this.getPokemon(m[5].split("[of]").pop()!.trim()).ability = m[4].split("ability:").pop()!;
    }
  }
  private checkHealItem(m: string[]): void {
    if (m.length === 5 && m[4].startsWith("[from] item:")) {
      const mon = this.getPokemon(m[2]);
      const item = toId(m[4].split("item:").pop()!);
      if (mon.item != null && !item.includes("berry") && !item.includes("herb")) mon.item = item;
    }
  }
  private checkHealAbility(m: string[]): void {
    if (m.length === 6 && m[4].startsWith("[from] ability:")) {
      const ability = toId(m[4].split("ability:").pop()!);
      if (ability === "hospitality") this.getPokemon(m[5].replace("[of] ", "").trim()).ability = ability;
      else this.getPokemon(m[2]).ability = ability;
    }
  }

  private fieldStart(fieldStr: string): void {
    const field = fieldFromMessage(fieldStr);
    if (field.endsWith("_TERRAIN")) {
      for (const f of [...this.fields.keys()]) if (f.endsWith("_TERRAIN")) this.fields.delete(f);
    }
    this.fields.set(field, this.turn);
  }
  private fieldEnd(fieldStr: string): void {
    const field = fieldFromMessage(fieldStr);
    if (field !== "UNKNOWN") this.fields.delete(field);
  }

  private endIllusion(pokemonName: string, details: string): void {
    const illusioned = pokemonName.slice(0, 2) === this.playerRole ? this.activePokemon : this.opponentActivePokemon;
    if (!illusioned) throw new Error("Cannot end illusion without an active pokemon.");
    const illusionist = this.getPokemon(pokemonName, false, details);
    if (illusionist === illusioned) return;
    illusionist.switchIn(details);
    illusionist.status = illusioned.status;
    illusionist.setHpStatus(`${illusioned.currentHp}/${illusioned.maxHp}`);
    illusioned.wasIllusioned(this.fields);
  }

  private switch(pokemonStr: string, details: string, hpStatus: string): void {
    const role = pokemonStr.split(":")[0].slice(0, 2);
    if (role === this.playerRole) this.activePokemon?.switchOut(this.fields);
    else this.opponentActivePokemon?.switchOut(this.fields);
    const mon = this.getPokemon(pokemonStr, false, details);
    mon.switchIn(details);
    mon.setHpStatus(hpStatus);
  }

  private endTurn(turn: number): void {
    this.turn = turn;
    for (const mon of [this.activePokemon, this.opponentActivePokemon]) if (mon) mon.endTurn();
  }

  // ---- Battle.parse_request ---------------------------------------------------------------
  parseRequest(request: any): void {
    this.wait = !!request.wait;
    const side = request.side;
    this.availableMoves = [];
    this.availableSwitches = [];
    this.canTera = false;
    this.reviving = (side.pokemon ?? []).some((m: any) => m.reviving);
    this.trapped = false;
    this.forceSwitch = (request.forceSwitch ?? [false])[0];
    this.lastRequest = request;
    this.teampreview = !!request.teamPreview;
    if (side.pokemon.length) this.playerRole = side.pokemon[0].ident.slice(0, 2);
    this.updateTeamFromRequest(side);

    if ("active" in request) {
      const active = request.active[0];
      if (active.trapped) this.trapped = true;
      const me = this.activePokemon;
      if (me) this.availableMoves.push(...me.availableMovesFromRequest(active));
      if (active.canTerastallize) this.canTera = true;
    }
    if (!this.trapped) {
      for (const p of side.pokemon) {
        const mon = this.team.get(p.ident)!;
        if (this.reviving) { if (mon.fainted) this.availableSwitches.push(mon); }
        else if (!mon.active && !mon.fainted) this.availableSwitches.push(mon);
      }
    }
  }

  private updateTeamFromRequest(side: any): void {
    const falselyActive: Pokemon[] = [];
    const trulyActive: Pokemon[] = [];
    for (const p of side.pokemon) {
      if (!this.team.has(p.ident)) this.getPokemon(p.ident, true, p.details, p);
      const mon = this.team.get(p.ident)!;
      if (p.active && !mon.active) trulyActive.push(mon);
      else if (!p.active && mon.active) falselyActive.push(mon);
    }
    for (const m of falselyActive) m.wasIllusioned(this.fields);
    for (const m of trulyActive) m.switchIn();
    for (const p of side.pokemon) {
      if (this.team.has(p.ident)) this.team.get(p.ident)!.updateFromRequest(p);
      else this.getPokemon(p.ident, true, p.details, p);
    }
  }
}

function statusName(s: string): string {
  const u = s.toUpperCase();
  if (!["BRN", "FNT", "FRZ", "PAR", "PSN", "SLP", "TOX"].includes(u)) throw new Error(`unknown status ${s}`);
  return u;
}

export { typeFromName };
