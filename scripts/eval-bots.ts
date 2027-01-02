import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import * as ort from "onnxruntime-web";
import { createSeededRng, ismctsSearch } from "../src/ai/ismcts";
import {
  createOrtModelRunner,
  type ModelRegistry,
  type ModelRunner,
} from "../src/ai/modelRunner";
import { buildPovStateFromEvents, type PovEvent } from "../src/ai/povState";
import { pickSimpleBotAction } from "../src/ai/simpleBot";
import { ActionType, CARDS, decodeAction } from "../src/core/constants";
import { HanamikojiState } from "../src/core/engine";
import {
  DIFFICULTY_PRESETS,
  type DifficultyId,
  type DifficultyPreset,
} from "../src/ui/types";

interface CliOpts {
  mode: "vs-swallow" | "round-robin";
  games: number;
  seed: number;
  bots: DifficultyId[];
}

function parseArgs(argv: string[]): CliOpts {
  const opts: CliOpts = {
    mode: "vs-swallow",
    games: 20,
    seed: 0,
    bots: DIFFICULTY_PRESETS.map((p) => p.id),
  };
  for (const arg of argv) {
    if (arg.startsWith("--mode=")) {
      const v = arg.slice(7);
      if (v === "vs-swallow" || v === "round-robin") opts.mode = v;
      else throw new Error(`Invalid --mode=${v} (expected vs-swallow | round-robin)`);
    } else if (arg.startsWith("--games=")) {
      opts.games = Math.max(2, Number(arg.slice(8)) || 20);
      if (opts.games % 2 !== 0) opts.games += 1; // keep seat-balanced pairs
    } else if (arg.startsWith("--seed=")) {
      opts.seed = Number(arg.slice(7)) || 0;
    } else if (arg.startsWith("--bots=")) {
      const requested = arg
        .slice(7)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const valid = new Set(DIFFICULTY_PRESETS.map((p) => p.id));
      for (const r of requested) {
        if (!valid.has(r as DifficultyId)) {
          throw new Error(`Unknown bot id "${r}". Valid: ${Array.from(valid).join(", ")}`);
        }
      }
      opts.bots = requested as DifficultyId[];
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: npm run eval:bots -- [--mode=vs-swallow|round-robin] [--games=20] [--seed=0] [--bots=id1,id2,...]"
      );
      process.exit(0);
    }
  }
  return opts;
}

function getPreset(id: DifficultyId): DifficultyPreset {
  const p = DIFFICULTY_PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`Missing preset: ${id}`);
  return p;
}

async function chooseAction(
  preset: DifficultyPreset,
  pov: number,
  events: PovEvent[],
  runner: ModelRunner | null,
  rng: () => number
): Promise<{ actionId: number; ms: number }> {
  const t0 = performance.now();
  const povState = buildPovStateFromEvents(pov, events);

  if (preset.engine === "random" || preset.engine === "heuristic") {
    const actionId = pickSimpleBotAction(povState, preset.engine, rng);
    return { actionId, ms: performance.now() - t0 };
  }

  if (!runner) throw new Error(`ONNX runner required for preset "${preset.id}"`);
  const res = await ismctsSearch({
    state: povState.toTemplateState(),
    pov,
    tracker: povState.tracker,
    pendingGift: povState.pendingGift,
    pendingComp: povState.pendingComp,
    model: runner,
    oppSteps: povState.buildOppSteps(),
    config: {
      simulations: preset.simulations,
      beliefMode: preset.beliefMode,
      useResponseMask: preset.useResponseMask,
      maxWorlds: 20_000,
      maxHands: 256,
      maxZPerWorld: 28,
      likelihoodFloor: 1e-4,
      temperature: preset.temperature ?? 0,
      policyEpsilon: preset.policyEpsilon ?? 0,
      preferNoChoice: preset.preferNoChoice ?? false,
      valueBias: preset.valueBias ?? "none",
      valueBiasWeight: preset.valueBiasWeight ?? 0.45,
      roundEndMode: preset.roundEndMode ?? "standard",
      rngSeed: Math.floor(rng() * 0xffffffff),
    },
  });
  return { actionId: res.action, ms: performance.now() - t0 };
}

interface MatchResult {
  winner: 0 | 1 | null;
  rounds: number;
  msBySeat: [number, number];
  movesBySeat: [number, number];
}

async function playOneMatch(
  p0: DifficultyPreset,
  p1: DifficultyPreset,
  startPlayerId: 0 | 1,
  runner: ModelRunner | null,
  seed: number
): Promise<MatchResult> {
  const rng = createSeededRng(seed);
  const state = new HanamikojiState({ startPlayerId });
  const events: [PovEvent[], PovEvent[]] = [[], []];
  const msBySeat: [number, number] = [0, 0];
  const movesBySeat: [number, number] = [0, 0];
  let startedRound = -1;

  const dealInitial = () => {
    while (!state.isTerminal() && state.isChanceNode() && !state.dealingDone) {
      const outcomes = state.chanceOutcomes();
      const pick = outcomes[Math.floor(rng() * outcomes.length)][0];
      state.applyAction(pick);
    }
    startedRound = state.roundNumber;
    for (const p of [0, 1] as const) {
      events[p].push({
        kind: "round_start",
        roundNumber: state.roundNumber,
        startPlayerId: state.startPlayerId,
        favor: state.favor.slice(),
        botHand: state.hands[p].slice(),
      });
    }
  };

  dealInitial();
  let guard = 0;
  while (!state.isTerminal() && guard < 400) {
    guard += 1;
    if (state.roundNumber !== startedRound) {
      dealInitial();
      continue;
    }
    if (state.isChanceNode()) {
      const pre0 = state.hands[0].length;
      const pre1 = state.hands[1].length;
      const outcomes = state.chanceOutcomes();
      const r = rng();
      let cum = 0;
      let cardIdx = outcomes[outcomes.length - 1][0];
      for (const [a, prob] of outcomes) {
        cum += prob;
        if (r < cum) {
          cardIdx = a;
          break;
        }
      }
      const drawnCard = CARDS[cardIdx];
      state.applyAction(cardIdx);
      const drawer: 0 | 1 | -1 =
        state.hands[0].length > pre0 ? 0 : state.hands[1].length > pre1 ? 1 : -1;
      if (drawer === 0 || drawer === 1) {
        events[drawer].push({ kind: "pov_draw", card: drawnCard });
        events[1 - drawer].push({ kind: "opp_draw" });
      }
      continue;
    }

    const actor = state.currentPlayer() as 0 | 1;
    const opp = (1 - actor) as 0 | 1;
    const preset = actor === 0 ? p0 : p1;
    const { actionId, ms } = await chooseAction(preset, actor, events[actor], runner, rng);
    msBySeat[actor] += ms;
    movesBySeat[actor] += 1;

    const { actionType } = decodeAction(actionId);
    events[actor].push({ kind: "pov_action", actionId });
    if (actionType === ActionType.SECRET) events[opp].push({ kind: "opp_secret" });
    else if (actionType === ActionType.DISCARD) events[opp].push({ kind: "opp_discard" });
    else events[opp].push({ kind: "opp_public_action", actionId });

    state.applyAction(actionId);
  }

  const rets = state.returns();
  const winner: 0 | 1 | null = rets[0] > 0 ? 0 : rets[1] > 0 ? 1 : null;
  return { winner, rounds: state.roundNumber + 1, msBySeat, movesBySeat };
}

function approxEloDiff(winRate: number): string {
  const p = Math.min(0.995, Math.max(0.005, winRate));
  const diff = Math.round(400 * Math.log10(p / (1 - p)));
  return (diff >= 0 ? "+" : "") + String(diff);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const needsModel = opts.bots.some((id) => getPreset(id).engine === "ismcts") || opts.mode === "vs-swallow";

  let runner: ModelRunner | null = null;
  if (needsModel) {
    const rootDir = process.cwd();
    const registry = JSON.parse(
      readFileSync(path.join(rootDir, "public", "models", "registry.json"), "utf-8")
    ) as ModelRegistry;
    const spec = registry.models[0];
    const onnxPath = path.join(rootDir, "public", spec.onnx_path);
    if (!existsSync(onnxPath)) {
      throw new Error(`Missing ONNX file: ${onnxPath}`);
    }
    const onnxBytes = new Uint8Array(readFileSync(onnxPath));
    runner = await createOrtModelRunner({
      ort,
      spec,
      modelSource: onnxBytes,
      numThreads: 1,
    });
  }

  const tStart = performance.now();

  if (opts.mode === "vs-swallow") {
    const baseline = getPreset("swallow");
    const targets = opts.bots.filter((id) => id !== "swallow");
    console.log(
      `\nEvaluating ${targets.length} bots vs swallow (120 sims, exact_uniform), ${opts.games} seat-balanced games each...\n`
    );
    const rows: Array<{
      id: string;
      wins: number;
      losses: number;
      draws: number;
      wr: number;
      elo: string;
      avgRounds: number;
      msPerMove: number;
    }> = [];

    for (const id of targets) {
      const bot = getPreset(id);
      let wins = 0;
      let losses = 0;
      let draws = 0;
      let totalRounds = 0;
      let totalMs = 0;
      let totalMoves = 0;

      for (let g = 0; g < opts.games; g++) {
        const botIsP0 = g % 2 === 0;
        const startPlayer: 0 | 1 = (g >> 1) % 2 === 0 ? 0 : 1;
        const res = botIsP0
          ? await playOneMatch(bot, baseline, startPlayer, runner, opts.seed + g * 97 + id.length * 13)
          : await playOneMatch(baseline, bot, startPlayer, runner, opts.seed + g * 97 + id.length * 13);
        const botSeat = botIsP0 ? 0 : 1;
        if (res.winner === botSeat) wins += 1;
        else if (res.winner === null) draws += 1;
        else losses += 1;
        totalRounds += res.rounds;
        totalMs += res.msBySeat[botSeat];
        totalMoves += res.movesBySeat[botSeat];
      }

      const wr = (wins + 0.5 * draws) / opts.games;
      rows.push({
        id,
        wins,
        losses,
        draws,
        wr,
        elo: approxEloDiff(wr),
        avgRounds: totalRounds / opts.games,
        msPerMove: totalMoves > 0 ? totalMs / totalMoves : 0,
      });
      process.stderr.write(`  done: ${id} (${(wr * 100).toFixed(1)}% vs swallow)\n`);
    }

    rows.sort((a, b) => b.wr - a.wr);
    console.log("Bot       | W-L-D      | WinRate | RelElo | AvgRds | ms/move");
    console.log("----------+------------+---------+--------+--------+--------");
    for (const r of rows) {
      console.log(
        `${r.id.padEnd(9)} | ${`${r.wins}-${r.losses}-${r.draws}`.padEnd(10)} | ${(r.wr * 100)
          .toFixed(1)
          .padStart(6)}% | ${r.elo.padStart(6)} | ${r.avgRounds
          .toFixed(2)
          .padStart(6)} | ${r.msPerMove.toFixed(1).padStart(7)}`
      );
    }
    console.log(`\nElapsed: ${((performance.now() - tStart) / 1000).toFixed(1)}s`);
  } else {
    const ids = opts.bots;
    const n = ids.length;
    const score = Array.from({ length: n }, () => new Float64Array(n));
    const totalPairs = (n * (n - 1)) / 2;
    let donePairs = 0;

    console.log(`\nRound-robin (${n} bots, ${opts.games} seat-balanced games/pair, ${totalPairs} pairs)...\n`);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const pi = getPreset(ids[i]);
        const pj = getPreset(ids[j]);
        let wi = 0;
        let wj = 0;
        for (let g = 0; g < opts.games; g++) {
          const iIsP0 = g % 2 === 0;
          const startPlayer: 0 | 1 = (g >> 1) % 2 === 0 ? 0 : 1;
          const seed = opts.seed + i * 10007 + j * 1009 + g * 97;
          const res = iIsP0
            ? await playOneMatch(pi, pj, startPlayer, runner, seed)
            : await playOneMatch(pj, pi, startPlayer, runner, seed);
          const seatI = iIsP0 ? 0 : 1;
          if (res.winner === seatI) wi += 1;
          else if (res.winner === null) {
            wi += 0.5;
            wj += 0.5;
          } else wj += 1;
        }
        score[i][j] = wi / opts.games;
        score[j][i] = wj / opts.games;
        donePairs += 1;
        process.stderr.write(`  [${donePairs}/${totalPairs}] ${ids[i]} vs ${ids[j]}: ${(score[i][j] * 100).toFixed(0)}%\n`);
      }
    }

    const header = "          " + ids.map((id) => id.slice(0, 6).padStart(7)).join("") + "  |  Avg%";
    console.log(header);
    console.log("-".repeat(header.length));
    for (let i = 0; i < n; i++) {
      let sum = 0;
      const cells = ids.map((_, j) => {
        if (i === j) return "    -  ";
        sum += score[i][j];
        return `${(score[i][j] * 100).toFixed(0).padStart(5)}% `;
      });
      const avg = n > 1 ? (sum / (n - 1)) * 100 : 0;
      console.log(`${ids[i].padEnd(9)} ${cells.join("")} | ${avg.toFixed(1).padStart(5)}%`);
    }
    console.log(`\nElapsed: ${((performance.now() - tStart) / 1000).toFixed(1)}s`);
  }

  if (runner) await runner.dispose();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
