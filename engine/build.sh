#!/bin/sh
# Build poke_engine_wasm.wasm. Local paths (your home folder, the cargo registry, this checkout) are
# remapped so they aren't embedded in the published binary's panic messages.
set -eu
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"
RUSTUP="${RUSTUP_HOME:-$HOME/.rustup}"
CARGO_DIR="${CARGO_HOME:-$HOME/.cargo}"
export PATH="$CARGO_DIR/bin:$PATH"
# RUSTFLAGS replaces .cargo/config.toml's rustflags, so the getrandom backend cfg is repeated here.
export RUSTFLAGS="--cfg getrandom_backend=\"custom\" \
  --remap-path-prefix=$ROOT=/showdown-web \
  --remap-path-prefix=$RUSTUP=/rustup \
  --remap-path-prefix=$CARGO_DIR=/cargo"
cargo build --release
W=target/wasm32-unknown-unknown/release/poke_engine_wasm.wasm
if strings "$W" | grep -q "$HOME"; then echo "local paths still embedded in $W" >&2; exit 1; fi
echo "built $W ($(wc -c < "$W") bytes)"
