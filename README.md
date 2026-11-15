# Edit offline, merge on reconnect

[![ci](https://github.com/ce-net/demo-demo-offline-merge/actions/workflows/ci.yml/badge.svg)](https://github.com/ce-net/demo-demo-offline-merge/actions/workflows/ci.yml)

A laptop and a phone (two local processes) share a parts list. Pull the virtual cable. Change the quantity of part 12
on one and rename it on the other; delete part 7 on one and edit it on the other. Plug the cable back in. Both sides
show the same list within a second, the output says how each conflict was resolved, and both state hashes match.

Try it in your browser (both replicas run in the page): https://ce-net.github.io/demo-demo-offline-merge/

## Run it in under 5 minutes

Needs Rust (stable) and, for the TypeScript replica, Node 18+. Every dependency is public: `ce-db-core` from
[ce-net/ce-db-rs](https://github.com/ce-net/ce-db-rs), `@ce-net/db` from [ce-net/ce-db-ts](https://github.com/ce-net/ce-db-ts),
and crates.io / npm.

```sh
git clone https://github.com/ce-net/demo-demo-offline-merge && cd demo-demo-offline-merge
cargo run -- scenario partition-1                 # the story: two Rust replica processes and the cable
cargo run -- scenario all                         # all five partitions
(cd ts && npm ci && npm run build)                # the TypeScript replica
cargo run -- scenario all --phone ts              # the phone is now the TypeScript replica (node)
```

```
partition-1  The story: quantity against rename on part 12, delete against edit on part 7
  laptop: rust replica process, pid 3059109   phone: rust replica process, pid 3059113   cable: 127.0.0.1:40691
    1000 laptop seeded 12 parts
  ---- cable pulled out
    2000 laptop set p12 qty=40                             hlc 2000.0.laptop
    2003 phone  set p12 name="M6 bolt, zinc plated"        hlc 2003.0.phone
    2010 laptop delete p7                                  hlc 2010.0.laptop
    2020 phone  set p7 qty=9                               hlc 2020.0.phone
  ---- cable plugged in: both sides equal after 49 ms (20 sync messages dropped while apart)
       p12  name  phone "M6 bolt, zinc plated" wins  (only one side wrote this field: both edits kept)
       p12  qty   laptop 40 wins  (only one side wrote this field: both edits kept)
       p7   row   laptop deleted wins over phone qty=9  (delete beats edit)
       laptop took: p12 name="M6 bolt, zinc plated"
       phone took: p12 qty=40, p7 removed
  laptop 2891c5de7869e5f598e0d782899e872088e715056a86efd101c04d14696ecf83
  phone  2891c5de7869e5f598e0d782899e872088e715056a86efd101c04d14696ecf83   equal
  golden 2891c5de7869e5f598e0d782899e872088e715056a86efd101c04d14696ecf83 (db-conformance M1)  PASS
```

The step times (`1000`, `2000`, ...) are the scripted wall clocks of each device, so every run makes the same op logs
and the same hashes. The convergence time is real.

## The rules

| | |
|---|---|
| Field by field | Each field of a part is decided on its own. A quantity changed on one side and a name changed on the other are both kept. |
| Later hybrid clock wins | When both sides wrote the same field, the write with the higher hybrid logical clock (wall ms, counter, device name) wins. A device whose clock is slow still stamps its edit after any write it has already seen (scenario 3). |
| Delete beats edit | A deleted part stays deleted, whatever the other side did to it and whenever. The edits it overrode are listed. |
| Typed | Every edit is checked against the `Part` record (`#[derive(Record)]` in Rust, `defineRecord` in TypeScript) before it enters the log: `invalid qty: expected an integer in u32`, `invalid name: 44 long, the limit is 40`. |

The state is a pure function of the set of ops, so two replicas holding the same ops hold the same rows, in any arrival
order. The state hash is SHA-256 over each live row's canonical ce-db encoding, then the deleted keys. The full
contract is section M1 to M5 of [db-conformance/SCENARIOS.md](https://github.com/ce-net/db-conformance/blob/main/SCENARIOS.md).

## Proof

Five scripted partitions, the same files as db-conformance `golden/merge/` (CI checks they are equal):

| Scenario | What it checks | Golden state hash |
|---|---|---|
| partition-1 (M1) | the story above | `2891c5de7869e5f5...` |
| partition-2 (M2) | both sides change the same field of two parts; part 3 takes the phone's quantity and the laptop's bin | `68153f90ba85ed2e...` |
| partition-3 (M3) | the phone's clock is 2 s slow; its edit after seeing the laptop's write still wins; a same-millisecond write is decided by the counter | `5b92fef13c51bd6b...` |
| partition-4 (M4) | identical clock readings (the device name decides), both delete the same part, a delete beats two edits | `bff13b80f1699d89...` |
| partition-5 (M5) | two partitions, a new part on each side, two refused typed edits that never reach the log, delete against rename, edits of a deleted part refused | `71950bdf8db301d9...` |

Recorded 2026-11-15 on one 16-core ARM server under load, each scenario as two separate processes:

| Replicas | All five hashes equal the golden file | Time from plug-in to equal hashes |
|---|---|---|
| Rust + Rust | yes | 19 to 111 ms |
| Rust laptop + TypeScript phone | yes | 32 to 670 ms |
| TypeScript + TypeScript | yes | 41 to 391 ms |

[proof/](proof/) holds, per scenario, both replicas' op logs (`laptop.ops.jsonl`, `phone.ops.jsonl`, one canonical
JSON op per line) and `result.json` (hashes, rows, resolutions, each side's row diff, refusals). All three language
pairings write byte-identical files. CI re-runs every pairing and fails if any op log, result or hash differs from the
committed ones; it also checks that Rust and TypeScript register the same `Part` schema. Re-record with
`tools/record.sh`. Screenshots of the page: `proof/*.png`.

## Pieces (each one reusable)

| Cell | Rust | TypeScript | Job |
|---|---|---|---|
| `db.replica` | `crates/db-replica` | `ts/src/replica.ts` | A ce-db typed collection with an op log and a hybrid logical clock: local edits (typed checks), sync by version vector, merge, state hash. |
| `net.partition` | `crates/net-partition` | (in the page) | The virtual cable for tests: both peers connect to it; it forwards whole sync messages or drops them. |
| `db.diff` | `crates/db-diff` | `ts/src/diff.ts` | Which concurrent edits conflicted, which one won and by which rule, and each side's row diff (ce-db's `diff`). |
| driver | `src/main.rs` | `ts/src/check.ts`, `ts/src/proc.ts` | Starts the replica processes and the cable, plays a scenario, compares with the golden file. |
| page | | `ts/src/page.ts` -> `docs/` | Two replicas and a cable in the browser; hosted on GitHub Pages. |

Replica processes speak one JSON object per line: on the cable `{"t":"vv","vv":{...}}` every 30 ms and
`{"t":"ops","ops":[...]}` in answer, on the control socket `set`, `delete`, `state`, `log`, `quit`. That is all a third
language needs to join a run.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
