"""Build the same state through poke-engine's Python API and print State.to_string()."""
import json, sys
from poke_engine import Move, Pokemon, Side, SideConditions, State, VolatileStatusDurations

def mon(d):
    if d.get("fainted_placeholder"):
        return Pokemon.create_fainted()
    d = dict(d)
    d["moves"] = [Move(**m) for m in d.get("moves", [])]
    d["types"], d["base_types"] = tuple(d["types"]), tuple(d["base_types"])
    return Pokemon(**d)

def side(d):
    d = dict(d)
    d["pokemon"] = [mon(p) for p in d.get("pokemon", [])]
    if "side_conditions" in d: d["side_conditions"] = SideConditions(**d["side_conditions"])
    if "volatile_status_durations" in d: d["volatile_status_durations"] = VolatileStatusDurations(**d["volatile_status_durations"])
    if "volatile_statuses" in d: d["volatile_statuses"] = set(d["volatile_statuses"])
    return Side(**d)

j = json.load(open(sys.argv[1]))
j["side_one"], j["side_two"] = side(j["side_one"]), side(j["side_two"])
print(State(**j).to_string())
