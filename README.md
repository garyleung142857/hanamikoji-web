# hanamikoji-web

Serverless, static Player-vs-Bot Hanamikoji web app powered by `onnxruntime-web` (single-threaded WASM), `full_chain` Bayesian belief, and `SO-ISMCTS` in a Web Worker.

Designed to host **multiple models and neural architectures** as data (`public/models/*.onnx` + `registry.json`).

## Docs
- [docs/spec.md](docs/spec.md) — full architecture, multi-model contract, parity plan, and open questions
- [docs/RULES.md](docs/RULES.md) — official Hanamikoji rules
- [AGENTS.md](AGENTS.md) — quick context for starting an AI coding session in this repo

## Source Repo (Models & Parity Fixtures)
This repo consumes read-only artifacts exported from the sibling training repo:
`../hanamikoji-ataraxos`

To export the `.onnx` model (once `onnx` / `onnxscript` are installed in `../hanamikoji-ataraxos/.venv`):
```bash
cd ../hanamikoji-ataraxos
.venv/bin/python scripts/export_web_bot.py \
  --model runs/az_stage1_v4/best.pt \
  --id az_stage1_v4 \
  --out dist/web_bundle
```
Then copy:
- `dist/web_bundle/models/az_stage1_v4.onnx` → `public/models/az_stage1_v4.onnx`
- `dist/web_bundle/action_maps/v2_508.json` → `public/models/action_maps/v2_508.json`
- `dist/web_bundle/meta.json` → `public/models/meta.json`
- `dist/web_bundle/fixtures/*.json` → `tests/fixtures/`
- Update `sha256` / `source_commit` (and remove `"status": "pending_onnx_export"`) in `public/models/registry.json`.

## Pre-Seeded Artifacts
Already exported from `hanamikoji-ataraxos` commit `ecdc182` (`--skip-onnx`):
- `public/models/action_maps/v2_508.json` — exact 508-element `ACTION_MAP`
- `public/models/meta.json` — bundle metadata and SHA-256 of the action map
- `tests/fixtures/engine_games.json` — 20 seeded full games
- `tests/fixtures/obs_trace.json` — 12 mid-round `80-d` obs + sanitized `20-d` trace samples
- `tests/fixtures/pbs_belief.json` — 4 `world_deal_log_prior` + `full_chain` belief samples
- `tests/fixtures/model_io.json` — 8 PyTorch `ema_model` `(obs, trace) -> (logits, value)` reference cases

> Note: `../cards/` contains local card artwork PNGs; verify licensing/redistribution before committing them if this repo will be public.

## First Implementation Steps
1. Scaffold Vite + TypeScript + Vitest in this repo.
2. Add a `postinstall`/build script copying `onnxruntime-web` single-threaded `.wasm` files from `node_modules/onnxruntime-web/dist/` into gitignored `public/ort/`.
3. Implement `src/core/` (`constants`, `engine`, `encoders/v2_80d`, `history`, `responseMask`, `pbs`) and pass `tests/fixtures/{engine_games,obs_trace}.json`.
4. Implement `src/ai/` (`modelRunner`, `beliefChain`, `ismcts`, `botWorker`) and pass `pbs_belief.json` + `model_io.json` once `az_stage1_v4.onnx` is exported.
5. Build `src/ui/` (game setup, board, hand/action controls, reveal modal, rematch).
