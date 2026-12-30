# Agent Context — hanamikoji-web

## Goal
Build a **100% static, serverless** Hanamikoji Player-vs-Bot web app (Vite + TypeScript + `onnxruntime-web` single-threaded WASM + Web Worker). See [docs/spec.md](docs/spec.md) and [docs/RULES.md](docs/RULES.md).

## Key Architectural Rules
- **Source of truth:** Sibling Python repo at `../hanamikoji-ataraxos` (rules, trained checkpoints, `scripts/export_web_bot.py`).
- **Read-only exported artifacts:** Never hand-edit `public/models/action_maps/*.json`, `public/models/meta.json`, or `tests/fixtures/*.json`. Always regenerate via `../hanamikoji-ataraxos/scripts/export_web_bot.py`.
- **Single-threaded WASM only (default):** Static hosts like GitHub Pages do not support `COOP`/`COEP` headers required for `SharedArrayBuffer` / multi-threaded WASM.
- **Do not commit `.wasm` runtime binaries:** Copy `ort-wasm*.wasm` from `node_modules/onnxruntime-web/dist/` into gitignored `public/ort/` via a `postinstall` or build script.
- **Multi-model registry:** Load models lazily from `public/models/registry.json` behind an async `ModelRunner` interface (`src/ai/modelRunner.ts`). Validate `obs_version`, `trace_version`, and `action_map_id`; fail loudly on mismatches. Support `"trace_version": "none"` (`trace_input: null`) for future trace-free models.
- **No `_full_history` inside `botWorker.ts`:** Follow `../hanamikoji-ataraxos/analysis_engine.py:POVState` + `hanamikoji/belief_chain.py:build_opp_steps()`. Maintain one incremental POV event log (bot's own private cards + pure public opponent events) inside the worker. Never pass the human player's hand, secret, discards, or deck order to `botWorker.ts`.
- **Parity tolerances:**
  - `action_maps/v2_508.json`: exact string equality (508 actions)
  - `engine_games.json`: exact state/legal-action/return equality
  - `obs_trace.json`: `1e-6` max abs diff
  - `model_io.json` (ONNX vs PyTorch `fp32`): `1e-5` max abs diff
  - `pbs_belief.json`: `1e-4` max abs diff (match `max_worlds`, `max_z_per_world`, `max_hands_per_step`, `likelihood_floor`)

## Current State
- Repo initialized with Vite + TypeScript + Vitest + `onnxruntime-web@1.31.1` (single-threaded WASM copied to gitignored `public/ort/`), `ModelRunner`, parity test, and Node/browser Web Worker benchmarks (`scripts/bench-onnx.mjs`, `bench.html`).
- `az_stage1_v4.onnx` (847.5 KB, self-contained, `trace_len` input matching `encode_traces_gru`, `opset_version=17`, `dynamo=False`) is exported and passing `model_io.json` `fp32` parity (`maxLogitDiff = 6.68e-6`, `maxValDiff = 1.19e-7`).
- Measured Chrome Web Worker `numThreads=1` throughput: `batch=1` `0.165 ms` mean, `batch=256` `4.65 ms` mean (`full_chain 5×256`: `23.5 ms`). No custom TS forward pass needed.
- Local card artwork exists at `../cards/` — ask before copying into this repo if it will be published publicly.

## Git Convention
- Use semantic commit prefixes (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`).
- Run the project's lint/test script before committing.
