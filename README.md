# Spinach-koji (菠菜小路)

100% static, serverless Player-vs-Bot web game adapted from [Hanamikoji (花見小路)](https://boardgamegeek.com/boardgame/158600/hanamikoji), powered by `onnxruntime-web` (single-threaded WASM), Bayesian `full_chain` belief, and `SO-ISMCTS` in a Web Worker.

**Play live:** https://garyleung142857.github.io/hanamikoji-web/

## Features
- **Runs entirely in your browser:** no backend server, no `COOP`/`COEP` headers required.
- **Bilingual UI:** English and Traditional Chinese (`zh-TW`) with auto-detection and instant switching.
- **No-peeking AI boundary:** bots operate strictly on `POVState` (public info + their own private cards only). Human hand, secret, discards, and deck order never enter `botWorker.ts`.
- **11 distinct opponent personas** (see below) in a dropdown selector with plain-language descriptions.
- **In-game UX:** How to Play modal, anchored `Play` / `Choose` buttons with action-tray card previews, inline round reveal showing before/after favor dots, `localStorage` match save/resume, and WebP artwork (~130 KB total).
- **Automated deployment:** GitHub Actions workflow at [.github/workflows/deploy.yml](.github/workflows/deploy.yml) builds, typechecks, tests, and deploys to GitHub Pages on push to `main`.

## Opponents
All ISMCTS bots use `public/models/az_stage1_v4.onnx` (exported from `../hanamikoji-ataraxos`, commit `ecdc182`). Pure-TS bots (`Chick`, `Goose`) skip loading `.onnx`/`.wasm` until an ISMCTS persona is selected.

| Bot (`en` / `zh-TW`) | Engine | Sims | Belief | Quirk / Behavior |
| --- | --- | ---: | --- | --- |
| **Chick / 小雞** | pure-TS `random` | — | — | Picks an available action token uniformly, then picks cards uniformly. |
| **Goose / 呆鵝** | pure-TS `heuristic` | — | — | Naive marginal lane values + jitter (no opponent deduction or endgame solver). |
| **Dove / 斑鳩** *(default)* | ONNX policy | `0` | — | Softmax sampling at `T = 1.0`, `ε = 0`. |
| **Parrot / 鸚鵡** | ISMCTS | `120` | `exact_uniform` | Always offers 3-identical Gift or identical-pair Competition when legal. |
| **Magpie / 喜鵲** | ISMCTS | `120` | `exact_uniform` | Symmetric value bias favoring high-point items (`F`, `G`; weight `1.0`). |
| **Sparrow / 麻雀** | ISMCTS | `120` | `exact_uniform` | Symmetric value bias favoring low-point items (`A`, `B`, `C`; weight `1.0`). |
| **Hawk / 老鷹** | ISMCTS | `120` | `exact_uniform` | Aggressive — penalizes indecisive rounds (`-0.75 + 0.25·v`). |
| **Penguin / 企鵝** | ISMCTS | `120` | `exact_uniform` | Defensive — rewards surviving indecisive rounds (`+0.45 + 0.25·v`). |
| **Swallow / 燕子** | ISMCTS | `120` | `exact_uniform` | Plain baseline with no personality bias. |
| **Owl / 貓頭鷹** | ISMCTS | `200` | `full_chain` | Standard AlphaZero ISMCTS with Bayesian posterior over opponent hands. |
| **Crow / 烏鴉** | ISMCTS | `600` | `full_chain` | Deeper Bayesian ISMCTS search (3× Owl's simulation budget). |

## Quick Start
```bash
npm install        # also copies ort-wasm*.wasm/.mjs into gitignored public/ort/
npm run dev        # local Vite dev server
npm run typecheck  # tsc --noEmit
npm test           # Vitest suite (rules, obs/trace, ONNX, belief, and bot-variant tests)
npm run build      # copy ORT assets + typecheck + production build to dist/
```

## Bot Evaluation
Compare bot win rates and latencies locally in Node (strict `POVState`, seat-balanced pairs):
```bash
# Every bot vs Swallow (120 sims, exact_uniform)
npm run eval:bots -- --mode=vs-swallow --games=40

# Full or filtered round-robin matrix
npm run eval:bots -- --mode=round-robin --games=20 --bots=chick,goose,dove,swallow,owl
```

## Model Exports & Parity Fixtures
Read-only artifacts are exported from the sibling training repo `../hanamikoji-ataraxos` (`az_stage1_v4.onnx`, `action_maps/v2_508.json`, `meta.json`, and `tests/fixtures/*.json` are already exported and passing parity checks):
```bash
cd ../hanamikoji-ataraxos
.venv/bin/python scripts/export_web_bot.py \
  --model runs/az_stage1_v4/best.pt \
  --id az_stage1_v4 \
  --out dist/web_bundle
```
Copy `models/*.onnx`, `action_maps/v2_508.json`, and `meta.json` into `public/models/`, copy `fixtures/*.json` into `tests/fixtures/`, and update `sha256` / `source_commit` in `public/models/registry.json`.

## Docs
- [docs/spec.md](docs/spec.md) — architecture, multi-model contract, and parity tolerances
- [docs/RULES.md](docs/RULES.md) — Hanamikoji rules reference
- [AGENTS.md](AGENTS.md) — quick context for coding sessions

## Credits
- Adapted from [Hanamikoji (花見小路)](https://boardgamegeek.com/boardgame/158600/hanamikoji).
- Item icons generated with [irasutoya.pro](https://irasutoya.pro/).
