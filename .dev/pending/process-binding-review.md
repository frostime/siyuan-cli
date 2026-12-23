# Review Process Binding necessity

Status: pending (keep unchanged for now; reconsider later)

## Background

During the `config-schema-v2` review (2026-12-22), `src/workspace/binding/` was identified as one of the highest-complexity, lowest-ROI modules in `siyuan-cli`:

- Cross-platform process tree observation (`windows` / POSIX modules)
- Anchor matching (PID + start identity, degrading to PID + command signature)
- Two-call nonce confirmation protocol (`current bind` → separate `current confirm` → `cancel` vs `unbind`)
- Fail-closed behavior on incomplete ancestry (`requestSent: false`)

Because it anchors to an **OS process scope** rather than a logical Agent/session identity, it is fragile under shared shells/harnesses and wrapper scripts, and existing docs already recommend `.siyuan-cli.yaml` or `--workspace` first.

## Current decision

- Keep Process Binding **unchanged** for `config-schema-v2` (do not pull removal into the config/permission migration change).
- Revisit later whether to deprecate/remove it once `config-schema-v2` lands.
