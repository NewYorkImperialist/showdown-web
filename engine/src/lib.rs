//! poke-engine for the browser.
//!
//! The host passes a battle state as JSON whose fields and defaults mirror poke-engine's
//! Python constructors (`State(...)`, `Side(...)`, `Pokemon(...)`, `Move(...)` in
//! poke-engine-py/src/lib.rs), so the TypeScript port of showdown_rl/search.py builds the
//! same objects the Python bot builds. Conversions report bad names as errors instead of
//! panicking, because a panic aborts the whole wasm instance.
//!
//! ABI (no wasm-bindgen): the host writes UTF-8 into memory from `pe_alloc`, calls an
//! entry point with (ptr, len, ...), and gets back a pointer to [u32 little-endian length]
//! [UTF-8 JSON]; it frees both buffers with `pe_free`. The host also provides two imports
//! in module "env": `pe_now_ms() -> f64` (a millisecond clock, used by the MCTS time
//! limit) and `pe_random_fill(ptr, len)` (cryptographic random bytes, used to seed it).

use std::collections::HashSet;
use std::str::FromStr;
use std::time::Duration;

use poke_engine::choices::{Choices, MOVES};
use poke_engine::engine::abilities::Abilities;
use poke_engine::engine::items::Items;
use poke_engine::engine::state::{MoveChoice, PokemonVolatileStatus, Terrain, Weather};
use poke_engine::mcts::{perform_mcts, MctsResult};
use poke_engine::pokemon::PokemonName;
use poke_engine::state::{
    LastUsedMove, Move, Pokemon, PokemonIndex, PokemonMoves, PokemonNature, PokemonStatus,
    PokemonType, Side, SideConditions, SidePokemon, State, StateTerrain, StateTrickRoom,
    StateWeather, VolatileStatusBitset, VolatileStatusDurations,
};
use serde::Deserialize;
use serde_json::{json, Value};

// ---- host imports ----------------------------------------------------------------------

extern "C" {
    fn pe_random_fill(ptr: *mut u8, len: usize);
}

/// getrandom 0.3's custom backend (selected in .cargo/config.toml): rand seeds the MCTS
/// RNG from here.
#[no_mangle]
unsafe extern "Rust" fn __getrandom_v03_custom(
    dest: *mut u8,
    len: usize,
) -> Result<(), getrandom::Error> {
    pe_random_fill(dest, len);
    Ok(())
}

// ---- memory ------------------------------------------------------------------------------

#[no_mangle]
pub extern "C" fn pe_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn pe_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

unsafe fn read_input(ptr: *const u8, len: usize) -> Result<String, String> {
    let bytes = std::slice::from_raw_parts(ptr, len);
    String::from_utf8(bytes.to_vec()).map_err(|e| format!("input is not UTF-8: {e}"))
}

fn write_output(out: &Value) -> *mut u8 {
    let body = out.to_string().into_bytes();
    let total = 4 + body.len();
    let ptr = pe_alloc(total);
    unsafe {
        std::ptr::copy_nonoverlapping((body.len() as u32).to_le_bytes().as_ptr(), ptr, 4);
        std::ptr::copy_nonoverlapping(body.as_ptr(), ptr.add(4), body.len());
    }
    ptr
}

fn error(msg: String) -> *mut u8 {
    write_output(&json!({ "ok": false, "error": msg }))
}

// ---- JSON mirror of poke-engine-py's constructors -----------------------------------------
// Each default matches the corresponding #[pyo3(signature = (...))] default.

fn d_none() -> String { "none".into() }
fn d_typeless() -> String { "typeless".into() }
fn d_serious() -> String { "serious".into() }
fn d_zero_index() -> String { "0".into() }
fn d_move_none() -> String { "move:none".into() }
fn d_level() -> i8 { 50 }
fn d_100_i16() -> i16 { 100 }
fn d_pp() -> i8 { 16 }
fn d_types() -> (String, String) { ("normal".into(), "typeless".into()) }
fn d_evs() -> (u8, u8, u8, u8, u8, u8) { (85, 85, 85, 85, 85, 85) }
fn d_future_sight() -> (i8, String) { (0, "0".into()) }
fn d_pikachu() -> String { "pikachu".into() }

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct JMove {
    #[serde(default = "d_none")]
    id: String,
    #[serde(default = "d_pp")]
    pp: i8,
    #[serde(default)]
    disabled: bool,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct JPokemon {
    /// Set to true for the poke-engine "fainted placeholder" (Pokemon.create_fainted()).
    #[serde(default)]
    fainted_placeholder: bool,
    #[serde(default = "d_pikachu")]
    id: String,
    #[serde(default = "d_level")]
    level: i8,
    #[serde(default = "d_types")]
    types: (String, String),
    #[serde(default = "d_types")]
    base_types: (String, String),
    #[serde(default = "d_100_i16")]
    hp: i16,
    #[serde(default = "d_100_i16")]
    maxhp: i16,
    #[serde(default = "d_none")]
    ability: String,
    #[serde(default)]
    base_ability: String,
    #[serde(default = "d_none")]
    item: String,
    #[serde(default = "d_serious")]
    nature: String,
    #[serde(default = "d_evs")]
    evs: (u8, u8, u8, u8, u8, u8),
    #[serde(default = "d_100_i16")]
    attack: i16,
    #[serde(default = "d_100_i16")]
    defense: i16,
    #[serde(default = "d_100_i16")]
    special_attack: i16,
    #[serde(default = "d_100_i16")]
    special_defense: i16,
    #[serde(default = "d_100_i16")]
    speed: i16,
    #[serde(default = "d_none")]
    status: String,
    #[serde(default)]
    rest_turns: i8,
    #[serde(default)]
    sleep_turns: i8,
    #[serde(default)]
    weight_kg: f32,
    #[serde(default)]
    moves: Vec<JMove>,
    #[serde(default)]
    mega_evolved: bool,
    #[serde(default)]
    terastallized: bool,
    #[serde(default = "d_typeless")]
    tera_type: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(deny_unknown_fields, default)]
struct JSideConditions {
    aurora_veil: i8,
    crafty_shield: i8,
    healing_wish: i8,
    light_screen: i8,
    lucky_chant: i8,
    lunar_dance: i8,
    mat_block: i8,
    mist: i8,
    protect: i8,
    quick_guard: i8,
    reflect: i8,
    safeguard: i8,
    spikes: i8,
    stealth_rock: i8,
    sticky_web: i8,
    tailwind: i8,
    toxic_count: i8,
    toxic_spikes: i8,
    wide_guard: i8,
}

#[derive(Deserialize, Clone, Default)]
#[serde(deny_unknown_fields, default)]
struct JDurations {
    confusion: i8,
    encore: i8,
    lockedmove: i8,
    slowstart: i8,
    taunt: i8,
    yawn: i8,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct JSide {
    #[serde(default)]
    pokemon: Vec<JPokemon>,
    #[serde(default)]
    side_conditions: JSideConditions,
    #[serde(default = "d_zero_index")]
    active_index: String,
    #[serde(default)]
    baton_passing: bool,
    #[serde(default)]
    shed_tailing: bool,
    #[serde(default)]
    volatile_status_durations: JDurations,
    #[serde(default)]
    wish: (i8, i16),
    #[serde(default = "d_future_sight")]
    future_sight: (i8, String),
    #[serde(default)]
    force_switch: bool,
    #[serde(default)]
    force_trapped: bool,
    #[serde(default)]
    slow_uturn_move: bool,
    #[serde(default)]
    volatile_statuses: HashSet<String>,
    #[serde(default)]
    substitute_health: i16,
    #[serde(default)]
    attack_boost: i8,
    #[serde(default)]
    defense_boost: i8,
    #[serde(default)]
    special_attack_boost: i8,
    #[serde(default)]
    special_defense_boost: i8,
    #[serde(default)]
    speed_boost: i8,
    #[serde(default)]
    accuracy_boost: i8,
    #[serde(default)]
    evasion_boost: i8,
    #[serde(default = "d_move_none")]
    last_used_move: String,
    #[serde(default = "d_none")]
    switch_out_move_second_saved_move: String,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct JState {
    side_one: JSide,
    side_two: JSide,
    #[serde(default = "d_none")]
    weather: String,
    #[serde(default)]
    weather_turns_remaining: i8,
    #[serde(default = "d_none")]
    terrain: String,
    #[serde(default)]
    terrain_turns_remaining: i8,
    #[serde(default)]
    trick_room: bool,
    #[serde(default)]
    trick_room_turns_remaining: i8,
    #[serde(default)]
    team_preview: bool,
}

// ---- conversions (same logic as poke-engine-py's Into impls, with errors) ------------------

fn parse<T: FromStr>(what: &str, s: &str) -> Result<T, String> {
    T::from_str(s).map_err(|_| format!("unknown {what} '{s}'"))
}

fn to_move(m: &JMove) -> Result<Move, String> {
    let id: Choices = parse("move", &m.id)?;
    let choice = MOVES.get(&id).ok_or_else(|| format!("no move data for '{}'", m.id))?.clone();
    Ok(Move { id, disabled: m.disabled, pp: m.pp, choice })
}

fn empty_move() -> JMove {
    // PyMove::create_empty_move(): an empty id parses to Choices::NONE.
    JMove { id: String::new(), disabled: true, pp: 0 }
}

fn to_pokemon(p: &JPokemon) -> Result<Pokemon, String> {
    if p.fainted_placeholder {
        let mut mon = Pokemon::default();
        mon.hp = 0;
        return Ok(mon);
    }
    let mut moves = p.moves.clone();
    while moves.len() < 4 {
        moves.push(empty_move());
    }
    let base_ability = if p.base_ability.is_empty() { &p.ability } else { &p.base_ability };
    Ok(Pokemon {
        id: parse::<PokemonName>("pokemon", &p.id)?,
        level: p.level,
        types: (parse("type", &p.types.0)?, parse("type", &p.types.1)?),
        base_types: (parse("type", &p.base_types.0)?, parse("type", &p.base_types.1)?),
        hp: p.hp,
        maxhp: p.maxhp,
        ability: parse::<Abilities>("ability", &p.ability)?,
        base_ability: parse::<Abilities>("ability", base_ability)?,
        item: parse::<Items>("item", &p.item)?,
        nature: parse::<PokemonNature>("nature", &p.nature)?,
        evs: p.evs,
        attack: p.attack,
        defense: p.defense,
        special_attack: p.special_attack,
        special_defense: p.special_defense,
        speed: p.speed,
        status: parse::<PokemonStatus>("status", &p.status)?,
        rest_turns: p.rest_turns,
        sleep_turns: p.sleep_turns,
        weight_kg: p.weight_kg,
        mega_evolved: p.mega_evolved,
        terastallized: p.terastallized,
        tera_type: parse::<PokemonType>("type", &p.tera_type)?,
        moves: PokemonMoves {
            m0: to_move(&moves[0])?,
            m1: to_move(&moves[1])?,
            m2: to_move(&moves[2])?,
            m3: to_move(&moves[3])?,
        },
    })
}

fn to_side(s: &JSide) -> Result<Side, String> {
    let mut mons = Vec::with_capacity(6);
    for p in s.pokemon.iter().take(6) {
        mons.push(to_pokemon(p)?);
    }
    while mons.len() < 6 {
        let mut mon = Pokemon::default();
        mon.hp = 0;
        mons.push(mon);
    }
    let mut volatile_statuses = VolatileStatusBitset::default();
    for name in &s.volatile_statuses {
        // Same as the Python binding: names the engine doesn't know are skipped.
        if let Ok(vs) = PokemonVolatileStatus::from_str(name) {
            volatile_statuses.insert(vs);
        }
    }
    let c = &s.side_conditions;
    let d = &s.volatile_status_durations;
    let mut iter = mons.into_iter();
    let mut next = || iter.next().unwrap();
    Ok(Side {
        active_index: PokemonIndex::deserialize(&s.active_index),
        baton_passing: s.baton_passing,
        shed_tailing: s.shed_tailing,
        pokemon: SidePokemon { pkmn: [next(), next(), next(), next(), next(), next()] },
        side_conditions: SideConditions {
            aurora_veil: c.aurora_veil,
            crafty_shield: c.crafty_shield,
            healing_wish: c.healing_wish,
            light_screen: c.light_screen,
            lucky_chant: c.lucky_chant,
            lunar_dance: c.lunar_dance,
            mat_block: c.mat_block,
            mist: c.mist,
            protect: c.protect,
            quick_guard: c.quick_guard,
            reflect: c.reflect,
            safeguard: c.safeguard,
            spikes: c.spikes,
            stealth_rock: c.stealth_rock,
            sticky_web: c.sticky_web,
            tailwind: c.tailwind,
            toxic_count: c.toxic_count,
            toxic_spikes: c.toxic_spikes,
            wide_guard: c.wide_guard,
        },
        volatile_status_durations: VolatileStatusDurations {
            confusion: d.confusion,
            encore: d.encore,
            lockedmove: d.lockedmove,
            slowstart: d.slowstart,
            taunt: d.taunt,
            yawn: d.yawn,
        },
        wish: s.wish,
        future_sight: (s.future_sight.0, PokemonIndex::deserialize(&s.future_sight.1)),
        force_switch: s.force_switch,
        force_trapped: s.force_trapped,
        slow_uturn_move: s.slow_uturn_move,
        volatile_statuses,
        substitute_health: s.substitute_health,
        attack_boost: s.attack_boost,
        defense_boost: s.defense_boost,
        special_attack_boost: s.special_attack_boost,
        special_defense_boost: s.special_defense_boost,
        speed_boost: s.speed_boost,
        accuracy_boost: s.accuracy_boost,
        evasion_boost: s.evasion_boost,
        last_used_move: LastUsedMove::deserialize(&s.last_used_move),
        damage_dealt: Default::default(),
        switch_out_move_second_saved_move: parse("move", &s.switch_out_move_second_saved_move)?,
    })
}

fn to_state(j: &JState) -> Result<State, String> {
    let mut state = State {
        side_one: to_side(&j.side_one)?,
        side_two: to_side(&j.side_two)?,
        weather: StateWeather {
            weather_type: parse::<Weather>("weather", &j.weather)?,
            turns_remaining: j.weather_turns_remaining,
        },
        terrain: StateTerrain {
            terrain_type: parse::<Terrain>("terrain", &j.terrain)?,
            turns_remaining: j.terrain_turns_remaining,
        },
        trick_room: StateTrickRoom {
            active: j.trick_room,
            turns_remaining: j.trick_room_turns_remaining,
        },
        team_preview: j.team_preview,
        use_last_used_move: false,
        use_damage_dealt: false,
    };
    state.set_conditional_mechanics();
    Ok(state)
}

fn parse_state(ptr: *const u8, len: usize) -> Result<State, String> {
    let text = unsafe { read_input(ptr, len)? };
    let j: JState = serde_json::from_str(&text).map_err(|e| format!("bad state JSON: {e}"))?;
    to_state(&j)
}

fn movechoice_to_string(side: &Side, choice: &MoveChoice) -> String {
    match choice {
        MoveChoice::Switch(_) => format!("switch {}", choice.to_string(side)),
        _ => choice.to_string(side),
    }
}

fn result_json(result: &MctsResult, state: &State) -> Value {
    let side = |rows: &Vec<poke_engine::mcts::MctsSideResult>, s: &Side| -> Vec<Value> {
        rows.iter()
            .map(|r| {
                json!({
                    "move_choice": movechoice_to_string(s, &r.move_choice),
                    "total_score": r.total_score,
                    "visits": r.visits,
                })
            })
            .collect()
    };
    json!({
        "ok": true,
        "s1": side(&result.s1, &state.side_one),
        "s2": side(&result.s2, &state.side_two),
        "iteration_count": result.iteration_count,
    })
}

// ---- entry points ----------------------------------------------------------------------------

/// MCTS on one state, single-threaded. Same as poke_engine.monte_carlo_tree_search with
/// threads=1: `duration_ms` is the time budget unless `iterations` > 0.
#[no_mangle]
pub extern "C" fn pe_mcts(ptr: *const u8, len: usize, duration_ms: u32, iterations: u32) -> *mut u8 {
    let mut state = match parse_state(ptr, len) {
        Ok(s) => s,
        Err(e) => return error(e),
    };
    let (s1_options, s2_options) = state.root_get_all_options();
    let iterations = if s1_options.len() <= 1 { 100 } else { iterations };
    let result = perform_mcts(
        &mut state,
        s1_options,
        s2_options,
        Duration::from_millis(duration_ms as u64),
        iterations,
    );
    write_output(&result_json(&result, &state))
}

/// The engine's own text serialization of a state (State.to_string() in Python), used to
/// check that the TypeScript port builds exactly the states the Python bot builds.
#[no_mangle]
pub extern "C" fn pe_state_string(ptr: *const u8, len: usize) -> *mut u8 {
    match parse_state(ptr, len) {
        Ok(state) => write_output(&json!({ "ok": true, "state": state.serialize() })),
        Err(e) => error(e),
    }
}
