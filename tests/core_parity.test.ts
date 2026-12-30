import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HanamikojiState } from "../src/core/engine";
import { fillObs80, OBS_DIM } from "../src/core/encoders/v2_80d";
import {
  reconstructTracker,
  redactOppPrivateTracker,
  sanitizeTrace,
  STEP_DIM,
} from "../src/core/history";
import {
  enumerateWorldCount,
  enumerateWorlds,
  opponentHoldings,
  worldDealLogPrior,
} from "../src/core/pbs";
import { channelLive, maskedResponseIds } from "../src/core/responseMask";

const rootDir = path.resolve(import.meta.dirname, "..");

interface StateSnapshot {
  round_number: number;
  start_player_id: number;
  active_human: number;
  current_player: number;
  is_terminal: boolean;
  is_chance_node: boolean;
  is_dealing: boolean;
  is_drawing: boolean;
  favor: number[];
  tokens_used: boolean[][];
  hands: string[][];
  influences: Record<string, number>[];
  secrets: (string | null)[];
  discards: (string[] | null)[];
  gift_choices: string[] | null;
  competition_choices: string[][] | null;
  deck_counts: Record<string, number>;
  returns: number[];
  legal_actions: number[];
}

interface EngineStep {
  kind: "chance" | "player";
  actor?: number;
  action: number;
  legal_actions?: number[];
}

interface EngineGameFixture {
  games: Array<{
    seed: number;
    steps: EngineStep[];
    final_state: StateSnapshot;
  }>;
}

interface ObsTraceFixture {
  obs_version: string;
  trace_version: string;
  samples: Array<{
    seed: number;
    pov: number;
    state: StateSnapshot;
    history: number[];
    obs: number[];
    trace: number[][];
  }>;
}

interface PbsBeliefFixture {
  samples: Array<{
    seed: number;
    pov: number;
    state: StateSnapshot;
    history: number[];
    max_worlds: number;
    max_z_per_world: number;
    max_hands_per_step: number;
    likelihood_floor: number;
    n_worlds: number;
    worlds: Array<{
      opp_hand: number[];
      opp_secret: number[];
      opp_discards: number[];
      deal_log_prior: number;
      posterior: number;
    }>;
  }>;
}

function replayHistory(history: readonly number[]): HanamikojiState {
  const state = new HanamikojiState();
  for (const action of history) {
    state.applyAction(action);
  }
  return state;
}

function assertSnapshotEqual(state: HanamikojiState, expected: StateSnapshot): void {
  expect(state.roundNumber).toBe(expected.round_number);
  expect(state.startPlayerId).toBe(expected.start_player_id);
  expect(state.activeHuman).toBe(expected.active_human);
  expect(state.currentPlayer()).toBe(expected.current_player);
  expect(state.isTerminal()).toBe(expected.is_terminal);
  expect(state.isChanceNode()).toBe(expected.is_chance_node);
  expect(state.isDealing()).toBe(expected.is_dealing);
  expect(state.isDrawing).toBe(expected.is_drawing);
  expect(state.favor).toEqual(expected.favor);
  expect(state.tokensUsed).toEqual(expected.tokens_used);
  expect(state.hands.map((h) => [...h].sort())).toEqual(expected.hands.map((h) => [...h].sort()));
  expect([state.influencesAsRecord(0), state.influencesAsRecord(1)]).toEqual(expected.influences);
  expect(state.secrets).toEqual(expected.secrets);
  expect(state.discards).toEqual(expected.discards);
  expect(state.giftChoices).toEqual(expected.gift_choices);
  expect(state.competitionChoices).toEqual(expected.competition_choices);
  expect(state.deckCountsAsRecord()).toEqual(expected.deck_counts);
  expect(state.returns()).toEqual(expected.returns);
  expect(state.legalActions()).toEqual(expected.legal_actions);
}

describe("engine_games.json parity", () => {
  it("replays all 20 seeded full games with exact state and legal-action equality", () => {
    const fx = JSON.parse(
      readFileSync(path.join(rootDir, "tests", "fixtures", "engine_games.json"), "utf-8")
    ) as EngineGameFixture;

    expect(fx.games).toHaveLength(20);
    for (const game of fx.games) {
      const state = new HanamikojiState();
      for (const step of game.steps) {
        if (step.kind === "chance") {
          expect(state.isChanceNode()).toBe(true);
        } else {
          expect(state.isChanceNode()).toBe(false);
          expect(state.currentPlayer()).toBe(step.actor);
          expect(state.legalActions(step.actor)).toEqual(step.legal_actions);
        }
        state.applyAction(step.action);
      }
      assertSnapshotEqual(state, game.final_state);
    }
  });
});

describe("obs_trace.json parity", () => {
  it("matches 80-d obs and sanitized 20-d trace within 1e-6 for all 12 samples", () => {
    const fx = JSON.parse(
      readFileSync(path.join(rootDir, "tests", "fixtures", "obs_trace.json"), "utf-8")
    ) as ObsTraceFixture;

    expect(fx.obs_version).toBe("v2_80d");
    expect(fx.trace_version).toBe("v2_20d");
    expect(fx.samples).toHaveLength(12);

    let maxObsDiff = 0;
    let maxTraceDiff = 0;

    for (const sample of fx.samples) {
      const state = replayHistory(sample.history);
      assertSnapshotEqual(state, sample.state);

      const obs = fillObs80(state, sample.pov);
      expect(obs.length).toBe(OBS_DIM);
      for (let i = 0; i < OBS_DIM; i++) {
        maxObsDiff = Math.max(maxObsDiff, Math.abs(obs[i] - sample.obs[i]));
      }

      const tracker = reconstructTracker(state);
      const redacted = redactOppPrivateTracker(tracker, sample.pov);
      const trace = sanitizeTrace(redacted.toTrace(sample.pov), redacted.length);
      expect(trace.length).toBe(sample.trace.length * STEP_DIM);

      for (let r = 0; r < sample.trace.length; r++) {
        for (let c = 0; c < STEP_DIM; c++) {
          maxTraceDiff = Math.max(maxTraceDiff, Math.abs(trace[r * STEP_DIM + c] - sample.trace[r][c]));
        }
      }
    }

    expect(maxObsDiff).toBeLessThan(1e-6);
    expect(maxTraceDiff).toBeLessThan(1e-6);
  });
});

describe("pbs_belief.json world enumeration & deal log-prior parity", () => {
  it("matches exact world set, DP count, and worldDealLogPrior within 1e-6", () => {
    const fx = JSON.parse(
      readFileSync(path.join(rootDir, "tests", "fixtures", "pbs_belief.json"), "utf-8")
    ) as PbsBeliefFixture;

    expect(fx.samples.length).toBeGreaterThan(0);

    const worldKey = (h: ArrayLike<number>, s: ArrayLike<number>, d: ArrayLike<number>) =>
      `${Array.from(h).join(",")}|${Array.from(s).join(",")}|${Array.from(d).join(",")}`;

    let maxLogPriorDiff = 0;

    for (const sample of fx.samples) {
      const state = replayHistory(sample.history);
      assertSnapshotEqual(state, sample.state);

      const worlds = enumerateWorlds(state, sample.pov, sample.max_worlds);
      expect(worlds.length).toBe(sample.n_worlds);
      expect(enumerateWorldCount(state, sample.pov)).toBe(sample.n_worlds);

      const logPrior = worldDealLogPrior(state, sample.pov, worlds);
      const expectedByKey = new Map<string, number>();
      for (const w of sample.worlds) {
        expectedByKey.set(worldKey(w.opp_hand, w.opp_secret, w.opp_discards), w.deal_log_prior);
      }

      expect(expectedByKey.size).toBe(sample.n_worlds);
      for (let i = 0; i < worlds.length; i++) {
        const key = worldKey(worlds[i].oppHand, worlds[i].oppSecret, worlds[i].oppDiscards);
        expect(expectedByKey.has(key)).toBe(true);
        maxLogPriorDiff = Math.max(maxLogPriorDiff, Math.abs(logPrior[i] - expectedByKey.get(key)!));
      }
    }

    expect(maxLogPriorDiff).toBeLessThan(1e-6);
  });
});

describe("no-leak invariants", () => {
  it("obs, redacted trace, PBS holdings, worlds, and log-prior ignore opponent private cards", () => {
    const fx = JSON.parse(
      readFileSync(path.join(rootDir, "tests", "fixtures", "pbs_belief.json"), "utf-8")
    ) as PbsBeliefFixture;
    const sample = fx.samples[0];
    const baseState = replayHistory(sample.history);
    const pov = sample.pov;
    const opp = 1 - pov;

    const spoofed = baseState.clone();
    // Corrupt opponent's private cards with impossible values
    spoofed.hands[opp] = ["A", "A", "A", "A"];
    spoofed.secrets[opp] = "G";
    spoofed.discards[opp] = ["G", "G"];

    expect(Array.from(fillObs80(spoofed, pov))).toEqual(Array.from(fillObs80(baseState, pov)));

    const hBase = opponentHoldings(baseState, pov);
    const hSpoof = opponentHoldings(spoofed, pov);
    expect(Array.from(hSpoof.unknownPool)).toEqual(Array.from(hBase.unknownPool));
    expect(hSpoof.oppTotal).toBe(hBase.oppTotal);

    const wBase = enumerateWorlds(baseState, pov, sample.max_worlds);
    const wSpoof = enumerateWorlds(spoofed, pov, sample.max_worlds);
    expect(wSpoof).toEqual(wBase);
    expect(Array.from(worldDealLogPrior(spoofed, pov, wSpoof))).toEqual(
      Array.from(worldDealLogPrior(baseState, pov, wBase))
    );

    const baseRedacted = redactOppPrivateTracker(reconstructTracker(baseState), pov);
    // Even asking for opponent POV on the redacted tracker reveals zero opp private cards
    const oppTrace = baseRedacted.toTrace(opp);
    for (let r = 0; r < baseRedacted.length; r++) {
      const base = r * STEP_DIM;
      // Deal (4), draw (4) for opp, secret (0) for opp, discard (1) for opp must have zero cols 6..12
      const ev = baseRedacted.events[r];
      const isDeal = ev.kind === "deal";
      const isOppPrivate =
        (ev.kind === "draw" && ev.player === opp) ||
        (ev.kind === "secret" && ev.player === opp) ||
        (ev.kind === "discard" && ev.player === opp);
      if (isDeal || isOppPrivate) {
        for (let c = 6; c < 13; c++) {
          expect(oppTrace[base + c]).toBe(0);
        }
      }
    }
  });

  it("responseMask returns empty outside respond turns and stays safe on live channel", () => {
    const state = new HanamikojiState();
    expect(channelLive(state, 0)).toBe(true);
    expect(maskedResponseIds(state)).toEqual([]);
  });
});
