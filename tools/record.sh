#!/bin/sh
# Re-record the proof: every scenario with Rust+Rust, Rust+TypeScript and TypeScript+TypeScript replica processes.
# proof/<scenario>/ holds the op logs and result of the Rust+Rust run; the other two must write the same files.
set -e
cd "$(dirname "$0")/.."
cargo build --quiet
(cd ts && npm run --silent build)
BIN=${CARGO_TARGET_DIR:-target}/debug/offline-merge
T=$(mktemp -d)
$BIN scenario all --out proof --summary "$T/rs+rs.json" > proof/run-rs-rs.log
$BIN scenario all --phone ts --out "$T/rs+ts" --summary "$T/rs+ts.json" > proof/run-rs-ts.log
$BIN scenario all --laptop ts --phone ts --out "$T/ts+ts" --summary "$T/ts+ts.json" > proof/run-ts-ts.log
for c in rs+ts ts+ts; do for d in proof/partition-*; do diff -r "$d" "$T/$c/$(basename "$d")"; done; echo "$c: op logs and results equal to rs+rs"; done
node -e '
const fs=require("fs"),t=process.argv[1];
const combos={};for(const c of ["rs+rs","rs+ts","ts+ts"])combos[c]=JSON.parse(fs.readFileSync(t+"/"+c+".json","utf8"));
fs.writeFileSync("proof/runs.json",JSON.stringify({recorded:new Date().toISOString().slice(0,10),combos},null,1)+"\n");' "$T"
(cd ts && node dist/src/check.js ../scenarios --logs ../proof)
rm -rf "$T"
