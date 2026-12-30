# Hanamikoji Serverless Web Game (Player vs. Bot) — Design Spec

Status: **Draft (design only — not yet implemented)**

## Goal

Build a **fully static, serverless** browser game (deployable to GitHub Pages, Cloudflare Pages, Netlify, or any static host) where a human plays Hanamikoji against one or more trained `hanamikoji-ataraxos` bots at **full strength** (`neural net` + `full_chain` Bayesian belief + `SO-ISMCTS`).

Zero backend, zero server cost, and designed to support **multiple models and multiple neural architectures** cleanly as data (`.onnx` + manifest entry) without rewriting JS forward-pass code for each new architecture.

## Why This Is Feasible (Verified Repo Facts)

- **Current model is tiny:** `AlphaZeroNet` has **212,101 parameters**:
  - `fp32`: **828.5 KB** (`.pt` files are 3.3 MB only because they also bundle `ema_model` and `optimizer` state)
  - `fp16`: **414.3 KB** (smaller compressed)
- **Existing ONNX exporter:** `hanamikoji/alphazero_net.py:export_to_onnx` already exports `(state, trace) -> (policy, value)` with dynamic batch axes.
- **Small core codebase:** `hanamikoji/{hanamikoji,ismcts,belief_chain,pbs,history,response_mask,constants,obs,utils}.py` totals **~2,762 lines of Python**.
- **Thin `pyspiel` coupling:** OpenSpiel is used only for base classes, `TERMINAL`/`CHANCE` constants, and observer wrappers — no C++ solvers are used.

## Chosen Architecture: Pure TS/JS Engine + `onnxruntime-web` (WASM) + Web Worker

### Why `onnxruntime-web` Over Hand-Rolled `Float32Array` Forward Passes
- Multiple models **with different future architectures** (e.g., Attention/Transformer, LSTM, MLP baselines, extra heads) are genuinely planned.
- Hand-rolling a custom `Float32Array` forward pass + binary weight packer duplicates ONNX and turns every new architecture into a JS rewrite + redeploy.
- With `onnxruntime-web`, the WASM runtime (`ort-wasm-simd-threaded.wasm` in `1.31.1`, **14.16 MB raw / 3.88 MB gzipped**) is paid **once** and amortized across all models; adding a new architecture with the same I/O contract becomes data-only (`.onnx` + registry entry).
- **Static-host constraint:** Use **single-threaded WASM** by default (`numThreads = 1`). Multi-threaded WASM requires `COOP`/`COEP` headers for `SharedArrayBuffer`, which static hosts like GitHub Pages do not support natively (without a service-worker hack like `coi-serviceworker`).
- **Offline/deterministic hosting:** Copy the matching `ort-wasm-simd-threaded.{wasm,mjs}` artifacts from `node_modules/onnxruntime-web/dist/` into `public/ort/` at build/postinstall time (gitignored — do not commit WASM binaries to git) and resolve `onnxruntime-web/wasm` with Vite's `onnxruntime-web-use-extern-wasm` condition so `dist/` ships only **one** copy of the `.wasm`.

### Rejected Alternative
- **Pyodide (Python-in-WASM):** Not viable — `open-spiel` has no Pyodide wheel, `torch` is impractical in Pyodide, and startup/MCTS performance is poor even after stripping both out.

### High-Level Component Map

```text
Repo 1: hanamikoji-ataraxos (this repo — source of truth for rules & models)
  scripts/export_web_bot.py
    └── emits a versioned export bundle (e.g. dist/web_bundle/<id>/):
        ├── models/<id>.onnx        # ema_model export
        ├── action_maps/<id>.json   # e.g. v2_508.json
        ├── fixtures/*.json         # Python golden parity fixtures
        └── meta.json               # source_commit, obs_version, trace_version, action_map_id, sha256

Repo 2: hanamikoji-web (sibling static Vite + TypeScript repo)
  ├── public/
  │   ├── ort/              # gitignored; copied from node_modules/onnxruntime-web/dist/ at build time
  │   └── models/
  │       ├── registry.json # list of playable bots, architectures, I/O versions
  │       ├── action_maps/  # imported verbatim from export bundle
  │       └── *.onnx        # lazy-loaded per selected bot (or served via GitHub Release / LFS)
  ├── src/core/
  │   ├── constants.ts      # DECK, DECK_POINT, CARDS, ACTION_MAP registry, ActionType
  │   ├── engine.ts         # HanamikojiState, legalActions, applyAction, clone, returns
  │   ├── encoders/         # versioned obs & trace builders (e.g. v2_80d, v2_20d)
  │   ├── history.ts        # TraceTracker, sanitizeTrace, redactOppPrivate
  │   ├── responseMask.ts   # Optional dead-channel dominated response filter
  │   └── pbs.ts            # enumerateWorlds, worldDealLogPrior, worldDealPrior, determinize
  ├── src/ai/
  │   ├── modelRunner.ts    # Async ModelRunner interface backed by onnxruntime-web
  │   ├── beliefChain.ts    # Full-chain Bayesian belief updater (batched evalBatch calls)
  │   ├── ismcts.ts         # Belief-consistent SO-ISMCTS (async; eval cache; PUCT)
  │   └── botWorker.ts      # Dedicated Web Worker owning ORT session + search loop
  ├── src/ui/
  │   ├── gameController.ts # Local game loop, deck shuffle, hidden-info isolation
  │   ├── components/       # Board, hand, token pills, Gift/Comp selector, reveal modal
  │   └── app.ts            # UI wiring, bot/model selector, difficulty presets, rematch
  └── tests/
      ├── fixtures/         # imported verbatim from export bundle (never hand-edited)
      └── parity.test.ts    # Verifies exact Python↔TS/ORT parity on golden fixtures
```

> Keeping `hanamikoji-web` as a separate sibling repo (matching `hanamikoji-openspiel`) isolates Node/Vite/Playwright tooling from Python training, avoids confusion with `web/` (the local POV analysis tool), keeps WASM/ONNX artifacts out of this repo's history, and makes public GitHub Pages deployment clean. To prevent parity drift, `hanamikoji-web` strictly treats exported `action_maps/`, `fixtures/`, and `meta.json` (`source_commit`) as read-only inputs produced by `scripts/export_web_bot.py`.

## Multi-Model Registry & Export Contract

### 1. Model Registry (`public/models/registry.json`)
Each playable bot entry declares its I/O contract explicitly so incompatible models fail loudly instead of silently producing garbage logits:

```json
{
  "models": [
    {
      "id": "az_stage1_v4",
      "label": "AZ Stage 1 v4 (GRU-ResNet)",
      "onnx_path": "models/az_stage1_v4.onnx",
      "dtype": "fp32",
      "obs_version": "v2_80d",
      "trace_version": "v2_20d",
      "action_map_id": "v2_508",
      "max_seq_len": 17,
      "io": {
        "state_input": "state",
        "trace_input": "trace",
        "trace_len_input": "trace_len",
        "policy_output": "policy",
        "value_output": "value"
      },
      "default_belief_mode": "full_chain",
      "default_sims": 200,
      "use_response_mask": false,
      "source_commit": "<git-sha>",
      "sha256": "<hex>"
    }
  ]
}
```

- **What ONNX abstracts:** Any internal architecture change (`Linear`, `ResNet`, `GRU`, `LSTM`, `Attention`, etc.) requires **zero TS code changes** if `obs_version`, `trace_version`, and `action_map_id` match.
- **What ONNX does NOT abstract:** Changing input features (e.g., 80-d → 100-d obs), trace encoding, or action space size still requires registering a corresponding encoder in `src/core/encoders/` and/or a new file under `action_maps/`. Unsupported versions must fail loudly at load time.

### 2. ONNX Export (`scripts/export_web_bot.py`)
- Export **`ema_model`** by default (matching `eval.py:load_net(..., use_ema=True)`).
- **GRU length handling (`trace_len_input`):** `hanamikoji/runtime.py:encode_traces_gru` gathers `h_all[b, max(seq_len - 1, 0)] * (seq_len > 0)` rather than taking `h_n` after trailing zero rows. `export_web_bot.py` wraps the model in `_WebExportWrapper(state, trace, trace_len)` (`int64` `trace_len`, shape `(batch,)`) so right-padded zeros never pollute the GRU state. (Without `trace_len`, `seq_len < 17` drifted by up to `3.66` in logits.)
- **Self-contained single-file export & dynamic batching:** Use `dynamo=False` with `dynamic_axes` and re-save with `onnx.save_model(..., save_as_external_data=False)` (`opset_version=17`). This avoids PyTorch `dynamo=True`'s external `.onnx.data` sidecar and broken dynamic output shapes (`VerifyOutputSizes` warnings), producing a single **847.5 KB** `.onnx` file.
- Record `source_commit`, `obs_version`, `trace_version`, `action_map_id`, and `.onnx` `sha256` in `meta.json` so `hanamikoji-web` can trace every model and fixture bundle back to an exact commit in `hanamikoji-ataraxos`.
- **Optional trace-free models:** If a future architecture omits `trace` (e.g., MLP-only), set `"trace_version": "none"` and `"trace_input": null` (omit `trace_len_input`) in `registry.json`; `modelRunner.ts` omits those input tensors.

### 3. Action Space Export (`action_maps/v2_508.json`)
Export the exact 508-element `ACTION_MAP` list from `hanamikoji/constants.py` rather than regenerating combination/sort order in TypeScript. Every action ID (`SECRET`, `DISCARD`, `GIFT`, `COMPETITION`, `RESPOND_GIFT`, `RESPOND_COMPETITION`) is guaranteed identical.

## `ModelRunner` Interface (`src/ai/modelRunner.ts`)

All search and belief modules depend only on this small async interface, never directly on `onnxruntime-web` internals:

```ts
export interface EvalResult {
  logits: Float32Array; // length = actionMap.length (e.g. 508)
  value: number;        // scalar in [-1, 1]
}

export interface EvalBatchResult {
  logits: Float32Array; // flat [batch * numActions]
  values: Float32Array; // flat [batch]
}

export interface ModelRunner {
  readonly spec: ModelSpec;
  eval(obs: Float32Array, trace?: Float32Array, seqLen?: number): Promise<EvalResult>;
  evalBatch(
    obsBatch: Float32Array,
    traceBatch: Float32Array | undefined,
    n: number
  ): Promise<EvalBatchResult>;
  dispose(): Promise<void>;
}
```

- **Lazy loading:** Only download and initialize the `.onnx` session for the currently selected bot inside `botWorker.ts`. Call `dispose()` when switching models to free WASM memory.
- **Single-model cache + reusable buffers:** Keep per-search `(obs, trace)` eval caches inside `ismcts.ts` and reuse scratch `Float32Array` buffers for tensor packing to reduce GC churn.
- **Async / batch=1 performance caveat:** `session.run()` is async with JS↔WASM tensor crossing per call.
  - `full_chain` belief is already naturally batched (up to `256` historical states per step in a single `evalBatch` call) — this plays to WASM SIMD's strengths.
  - Batch=1 `eval()` calls inside tight ISMCTS loops may show measurable JS↔WASM overhead. Benchmark early; if needed, add **small virtual-loss batching** (e.g., 8–16 parallel descents per `evalBatch` call) rather than abandoning ONNX.

## Engine, Tensor & Search Parity Requirements

### 80-d Observer Tensor (`v2_80d`, `hanamikoji/hanamikoji.py:_fill_geisha`)
- Per geisha `g` in `A..G` (`7 × 10 = 70` dims, starting at `offset = i * 10`):
  - `+0`: own hand count
  - `+1`: own influence
  - `+2`: opponent influence
  - `+3`: own secret indicator (`1.0` / `0.0`)
  - `+4`: own discard count
  - `+5`: `gift_choices` count
  - `+6`: `competition_choices[0]` count (left pair)
  - `+7`: `competition_choices[1]` count (right pair)
  - `+8`: relative favor `+ 1.0` (flip sign when `player === 1`)
  - `+9`: `DECK_POINT[g]` (`2, 2, 2, 3, 3, 4, 5`)
- Global (`10` dims):
  - `70..73`: P0 `tokens_used` (`0.0` / `1.0`)
  - `74..77`: P1 `tokens_used` (`0.0` / `1.0`)
  - `78`: `player === 0 ? 1.0 : 0.0`
  - `79`: reserved `0.0`

### 20-d Trace (`v2_20d`, `hanamikoji/history.py`)
- `0..4`: action type one-hot (`0=SECRET, 1=DISCARD, 2=GIFT, 3=COMPETITION, 4=draw/deal`)
- `5`: `is_pov` (`1.0` if acting/proposing player == POV)
- `6..12`: cards to POV (per-geisha count)
- `13..19`: cards to opponent (per-geisha count)
- `GIFT` / `COMPETITION` proposals emit no step vector; the merged proposal + response emits one vector at response time.
- Preserve `redactOppPrivate` and `sanitizeTrace` invariants so real opponent private cards never leak into simulation rollouts or belief updates.

### Full-Chain Belief (`hanamikoji/belief_chain.py`) & `pbs.py`
- Exact hypergeometric deal log-prior (`world_deal_log_prior`) using exact `BigInt` or log-factorial combinations (avoid JS safe-integer overflow).
- Enumerate valid opponent worlds `(h_now, s_now, d_now)` capped at `max_worlds = 20_000`.
- For each opponent action step in the current round:
  - Expand later-drawn multisets `Z` (`max_z_per_world = 28`).
  - Deduplicate historical opponent states by `(h_t, s_t, d_t)` and evaluate top `max_hands_per_step = 256` states in one `evalBatch` call.
  - Floor action likelihoods using explicit `likelihood_floor` config (note: `ISMCTSConfig` defaults to `1e-6` while `compute_full_chain_belief` defaults to `1e-4` — make the chosen value explicit in config).
- Handle world-truncation edge case gracefully: fall back to `exact_uniform` / `resample` if `n_enum === 0`.

### SO-ISMCTS (`hanamikoji/ismcts.py`)
- PUCT with edge availability counter:
  $$U(s, a) = c_{\text{puct}} \cdot P(s, a) \cdot \frac{\sqrt{\max(1, N_{\text{avail}}(s, a))}}{1 + N(s, a)}$$
  Default `c_puct = 1.5`.
- Optional `use_response_mask` toggle matching `hanamikoji/response_mask.py`.
- Per-search evaluation cache keyed by exact `(obs, trace)`.
- Redact the root tracker before cloning into simulations.

## Hidden-Information Isolation & Web Worker Protocol

Because there is no server, the browser holds the full deck and both hands in memory. That is acceptable for a casual shareable game (a player would have to inspect DevTools to cheat). However, **the bot AI itself must stay strictly leak-free**:

- `gameController.ts` (main thread) owns the real `HanamikojiState` (shuffled deck, both hands, secrets, discards) and **never** sends the human's hand, secret, discards, or deck order to `botWorker.ts`.
- **No `_full_history` in `botWorker.ts`:** Follow `analysis_engine.py:POVState` + `belief_chain.py:build_opp_steps()` — maintain a single incremental POV event log (bot's own private cards + pure public opponent events) that emits both the 20-d `TraceTracker` sequence and `opp_steps` (`_OppStep[]`) directly. No omniscient history, no `equiv.py`, and no post-hoc redaction inside the worker.
- On each bot turn, `gameController.ts` sends only:
  - Selected `model_id` (if changed, worker lazy-loads `.onnx` and disposes previous session)
  - Bot's own `pov` (`0` or `1`)
  - Public board state (influences, favor, tokens, pending gift/comp, incremental pure-public opponent steps matching `belief_chain.build_opp_steps`)
  - Bot's own private cards (hand, secret, discards) and bot's own `TraceTracker` events
  - Search config (`simulations`, `c_puct`, `belief_mode`, `temperature`, `use_response_mask`, `rng_seed`)
- `botWorker.ts` replies with:
  - Model-load progress (optional, on first load / model switch)
  - Search progress ticks (`sims_done`, `total_sims`, phase: `"belief" | "search"`)
  - Final `{ action_id, think_ms, n_enum_worlds, n_sims, top_moves? }` (keep `top_moves`/EV hidden during play unless user enables a post-game/debug toggle).

## Difficulty Presets & Performance Budget

Exact sim counts should be tuned after benchmarking `onnxruntime-web` + `beliefChain.ts` + `ismcts.ts` in desktop and mobile browsers:

| Preset | Mode | Starting Target |
| --- | --- | --- |
| **Instant** | Policy-only (`0` sims, raw model) | < 15 ms/move |
| **Easy** | `exact_uniform` + low sims | ~32–64 sims |
| **Standard** | `full_chain` + medium sims | ~150–250 sims |
| **Strong** | `full_chain` + high sims | ~400–800 sims |

### Verified Benchmarks (`az_stage1_v4`, `onnxruntime-web@1.31.1`, `numThreads = 1`)
Measured on desktop Linux x86_64 (Node `v22.23.4` and Chrome `158` Web Worker; Chrome rounds `performance.now()` to `0.1 ms` without COOP/COEP). Parity: `maxLogitDiff = 6.68e-6`, `maxValDiff = 1.19e-7` across all 8 `model_io.json` cases (`batch=1` and `batch=8`).

| Metric | Node WASM | Chrome Worker |
| --- | ---: | ---: |
| Fetch `.onnx` (847.5 KB) | — | `9.3 ms` (local) |
| Cold WASM + session create | `153.5 ms` | `182.4 ms` |
| `batch=1` (mean / p50) | `0.140 / 0.132 ms` | `0.165 / 0.200 ms` |
| `batch=8` (mean / p50) | `0.270 / 0.247 ms` | `0.289 / 0.300 ms` |
| `batch=16` (mean / p50) | `0.377 / 0.372 ms` | `0.410 / 0.400 ms` |
| `batch=128` (mean / p50) | `2.534 / 2.487 ms` | `2.395 / 2.400 ms` |
| `batch=256` (mean / p50) | `4.789 / 4.786 ms` | `4.650 / 4.700 ms` |
| 200 sims @ `batch=1` (NN only) | `26.3 ms` | `~33 ms` |
| 600 sims @ `batch=1` (NN only) | `79.0 ms` | `~99 ms` |
| `full_chain` `5 × 128` / `5 × 256` | `12.4 / 23.9 ms` | `12.0 / 23.5 ms` |

**Takeaway:** Single-threaded ORT WASM is fast enough without a custom TS forward pass or `gru_hidden` caching. Start with plain `batch=1` in `ismcts.ts` (keep `batch=8` virtual-loss batching as a 4× fallback only if end-to-end profiling warrants it). The primary remaining runtime risks are JS-side `pbs.ts` / `beliefChain.ts` / state cloning and the one-time `3.88 MB` gzipped WASM download.

Performance risks to benchmark next:
- Late-round `full_chain` JS work (`enumerateWorlds`, `max_z_per_world = 28`, state cloning) — yield progress ticks between steps so the UI stays responsive.
- Optional **per-move time cap** (e.g., 2–3s max) alongside sim count so Strong difficulty never stalls on slow phones.

## Gameplay & UX Scope (v1)

- **Game setup:** Choose **bot model** (from `registry.json`), seat (First / Second / Random), and difficulty.
- **Full multi-round match:** Follows `RULES.md` (11+ points or 4+ geisha favor wins; alternating starter; persistent favor across rounds).
- **Intuitive action controls:**
  - `SECRET`: pick 1 card.
  - `DISCARD`: pick 2 cards.
  - `GIFT`: pick 3 cards.
  - `COMPETITION`: pick 4 cards, split into Left/Right pairs (prevent duplicate split confusion).
  - `RESPOND_GIFT` / `RESPOND_COMPETITION`: clear click-to-take preview showing what you get vs. what bot gets.
- **Pacing & clarity:** Highlighted turn indicator, thinking/loading state, opponent secret reveal at round end, match summary & one-click rematch.
- **Persistence:** `localStorage` for preferred model, difficulty, seat, and optional local W/L record per bot.

## Verification & Parity Testing Plan

Generate golden JSON fixtures from Python via `scripts/export_web_bot.py`:

1. **`action_map` parity:** Length 508, exact ID-to-string equality.
2. **Engine parity:** Replay 20–50 seeded full games (actions + chance steps) comparing `legalActions`, hands, influences, favor, secrets, discards, `isTerminal`, `returns`.
3. **Encoder & trace parity:** At every decision step of sampled games, verify 80-d tensor and `(seq_len, 20)` trace match Python within `1e-6`.
4. **ONNX parity:** Run exported `.onnx` through `onnxruntime-web` (Node or headless browser) on fixed `(obs, trace)` fixtures (including `seq_len = 0, 1, 10, 17`, batch=1 and batch=32) and verify `policy_logits` and `value` match PyTorch within `1e-5` (`fp32`).
5. **PBS & `full_chain` parity:** On fixed mid-round positions, verify `n_worlds`, `world_deal_log_prior`, and posterior belief weights match Python within `1e-4` (with identical `max_hands_per_step`, `max_z_per_world`, `likelihood_floor`).
6. **Leak & benchmark checks:** Port core no-leak check from `tests/test_no_leak.py`, verify registry rejects mismatched `obs_version` / `trace_version` / `action_map_id`, and benchmark cold load, `full_chain` batch ms, and ISMCTS sims/sec (batch=1 vs. small virtual-loss batching).

## Open Questions Before Implementation

- **ORT version & ONNX opset:** Pin exact `onnxruntime-web` version and confirm whether `opset_version=18` works cleanly in single-threaded WASM or if `export_to_onnx` should target `opset_version=17`.
- **Precision per model:** Default to `fp32` `.onnx` (~830 KB for `AlphaZeroNet`) for exact parity; evaluate `fp16`/quantization only if future architectures get large.
- **Initial bundled model list:** Start with `runs/az_stage1_v4/best.pt` (`ema_model`) only, or also include earlier checkpoints (e.g., `v2`/`v3`) as selectable weaker bots?
- **Visual design / styling:** Reuse the dark table aesthetic from `web/styles.css` or design a fresh card-game layout tailored for mobile?
- **Post-game review:** Keep v1 strictly Player vs. Bot, or add a post-game "Show bot's move evaluation" toggle?
