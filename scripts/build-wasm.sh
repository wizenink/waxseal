#!/usr/bin/env bash
# Builds the Rust crate to WASM and generates ES-module bindings into web/src/wasm/pkg.
# Requires: rustup target wasm32-unknown-unknown, wasm-bindgen-cli matching Cargo.toml's pin.
# Optional: wasm-opt (binaryen) for a further ~15-30% size reduction.
set -euo pipefail
cd "$(dirname "$0")/.."

PIN=$(sed -n 's/^wasm-bindgen = "=\(.*\)"/\1/p' crates/waxseal-core/Cargo.toml)
HAVE=$(wasm-bindgen --version 2>/dev/null | awk '{print $2}' || true)
if [[ "$HAVE" != "$PIN" ]]; then
  echo "wasm-bindgen CLI $HAVE != crate pin $PIN. Run: cargo install wasm-bindgen-cli --version $PIN --locked" >&2
  exit 1
fi

cargo build -p waxseal-core --release --target wasm32-unknown-unknown
OUT=web/src/wasm/pkg
rm -rf "$OUT"
wasm-bindgen target/wasm32-unknown-unknown/release/waxseal_core.wasm \
  --out-dir "$OUT" --target web --omit-default-module-path --remove-name-section --remove-producers-section

if command -v wasm-opt >/dev/null; then
  wasm-opt -Os --enable-bulk-memory --enable-nontrapping-float-to-int \
    "$OUT/waxseal_core_bg.wasm" -o "$OUT/waxseal_core_bg.wasm"
fi
ls -l "$OUT"/*.wasm
