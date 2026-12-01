import json, sys
sys.argv = [sys.argv[0], sys.argv[1]]
exec(open("py_state.py").read().split("j = json.load")[0])
from poke_engine import State, monte_carlo_tree_search
j = json.load(open(sys.argv[1]))
j["side_one"], j["side_two"] = side(j["side_one"]), side(j["side_two"])
r = monte_carlo_tree_search(State(**j), 200, threads=1)
print(json.dumps({"iterations": r.total_visits, "s1": [[o.move_choice, o.visits] for o in r.side_one]}))
