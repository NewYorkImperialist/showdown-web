"""Record what the Python search bot sees and builds, for checking the TypeScript port.

Plays N games on the local server (our side picks random legal moves so positions vary; the
opponent is poke-env's heuristic bot) and writes one JSON line per decision:

    {"battle", "role", "turn", "lines": [protocol lines so far], "state": PEState.to_string(),
     "options": {engine option name: action index}}

The random parts of search.battle_to_state are replaced by a deterministic rule (DET below)
so the port can be required to produce byte-identical states:
- an opposing Pokemon's hidden set = the most likely consistent role from the stats file, its
  most frequent remaining moves, most likely ability / item / Tera (ties: smallest id);
- unseen opposing team slots are left empty (fainted placeholders).

Usage: .venv/bin/python web/parity/dump_python.py OUT.jsonl N_GAMES [p2]   (server on :8000)
("p2": the opponent sends the challenges, so the recorder plays as p2.)
"""
from __future__ import annotations

import asyncio
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from poke_env import AccountConfiguration
from poke_env.player import Player, SimpleHeuristicsPlayer
from poke_env.data import to_id_str

from showdown_rl import encoder_v4, search
from showdown_rl.agent import BATTLE_FORMAT
from showdown_rl.randbats_sets import species_key


def _argmax(odds: dict[str, float]) -> str | None:
    odds = {k: v for k, v in odds.items() if v > 0}
    return min(odds, key=lambda k: (-odds[k], k)) if odds else None


def det_sample_set(mon, rng, facts=None):
    revealed, ability, known_item, tera = search._known(mon, facts)
    item_filter = known_item if known_item not in (None, "none") else None
    stats = encoder_v4._STATS.get(species_key(mon) or "")
    best = None
    for name, role in sorted((stats or {}).get("roles", {}).items()):
        moves = {to_id_str(m): f for m, f in role.get("moves", {}).items()}
        if any(m not in moves for m in revealed):
            continue
        abilities = {to_id_str(a): f for a, f in role.get("abilities", {}).items()}
        items = {to_id_str(i): f for i, f in role.get("items", {}).items()}
        teras = {t.lower(): f for t, f in role.get("teraTypes", {}).items()}
        weight = role.get("weight", 1.0)
        for m in revealed:
            weight *= moves[m]
        if ability is not None:
            weight *= abilities.get(ability, 0.0)
        if tera is not None:
            weight *= teras.get(tera, 0.0)
        if item_filter is not None:
            weight *= items.get(item_filter, 0.0)
        if weight > 0 and (best is None or weight > best[0]):
            best = (weight, moves, abilities, items, teras)
    if best is None:
        return (list(revealed)[:4], ability or "none",
                known_item if known_item is not None else "none", tera or "typeless")
    _, moves, abilities, items, teras = best
    chosen = list(revealed)
    rest = sorted((m for m in moves if m not in chosen), key=lambda m: (-moves[m], m))
    chosen += rest[: max(0, 4 - len(chosen))]
    return (chosen[:4], ability or _argmax(abilities) or "none",
            known_item if known_item is not None else (_argmax(items) or "none"),
            tera or _argmax(teras) or "typeless")


search._sample_set = det_sample_set
search._unrevealed_opponents = lambda battle, rng: []


class Recorder(Player):
    """Random legal moves; records protocol lines and the search state at each decision."""

    def __init__(self, out, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.out = out
        self.lines: dict[str, list[str]] = {}
        self.decisions = 0
        self.errors = 0

    async def _handle_battle_message(self, split_messages):
        tag = split_messages[0][0].lstrip(">").strip()
        log = self.lines.setdefault(tag, [])
        for msg in split_messages[1:]:
            if msg and len(msg) > 1:
                log.append("|".join(msg))
        await super()._handle_battle_message(split_messages)

    def choose_move(self, battle):
        if not battle.wait:
            try:
                state = search.battle_to_state(battle, random.Random(0)).to_string()
                row = {"battle": battle.battle_tag, "role": battle.player_role, "turn": battle.turn,
                       "lines": list(self.lines.get(battle.battle_tag, [])), "state": state,
                       "options": search.legal_options(battle)}
                self.out.write(json.dumps(row) + "\n")
                self.decisions += 1
            except BaseException as exc:  # record conversion failures, keep playing
                if isinstance(exc, (KeyboardInterrupt, SystemExit)):
                    raise
                self.errors += 1
                print(f"[{battle.battle_tag} turn {battle.turn}] {type(exc).__name__}: {exc}")
        return self.choose_random_move(battle)


async def main(out_path: str, games: int, as_p2: bool = False) -> None:
    tag = random.randint(1000, 9999)
    with open(out_path, "w") as out:
        rec = Recorder(out, account_configuration=AccountConfiguration(f"Parity{tag}", None),
                       battle_format=BATTLE_FORMAT, max_concurrent_battles=1)
        opp = SimpleHeuristicsPlayer(account_configuration=AccountConfiguration(f"Heur{tag}", None),
                                     battle_format=BATTLE_FORMAT, max_concurrent_battles=1)
        if as_p2:  # the challenger is p1
            await opp.battle_against(rec, n_battles=games)
        else:
            await rec.battle_against(opp, n_battles=games)
    print(f"{games} games, {rec.decisions} decisions recorded, {rec.errors} conversion errors -> {out_path}")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], int(sys.argv[2]), len(sys.argv) > 3 and sys.argv[3] == "p2"))
