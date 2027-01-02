import { describe, expect, it } from "vitest";
import {
  computeValueBias,
  createSeededRng,
  evaluateRoundBoundary,
  isNoChoiceOfferAction,
  ismctsSearch,
} from "../src/ai/ismcts";
import type { ModelRunner } from "../src/ai/modelRunner";
import { buildPovStateFromEvents, type PovEvent } from "../src/ai/povState";
import { pickSimpleBotAction } from "../src/ai/simpleBot";
import { ActionType, CARDS, decodeAction, encodeAction } from "../src/core/constants";
import { HanamikojiState } from "../src/core/engine";
import { TraceTracker } from "../src/core/history";

function makeConstantModel(logitsByAction: Record<number, number>, value = 0): ModelRunner {
  const numActions = 508;
  const baseLogits = new Float32Array(numActions);
  for (const [k, v] of Object.entries(logitsByAction)) {
    baseLogits[Number(k)] = v;
  }
  return {
    spec: {
      id: "stub",
      label: "Stub",
      onnx_path: "",
      dtype: "fp32",
      obs_version: "v2_80d",
      trace_version: "v2_20d",
      action_map_id: "v2_508",
      max_seq_len: 17,
      io: {
        state_input: "state",
        trace_input: "trace",
        policy_output: "policy",
        value_output: "value",
      },
      default_belief_mode: "exact_uniform",
      default_sims: 0,
      use_response_mask: false,
      source_commit: "test",
      sha256: null,
    },
    dims: { obsDim: 80, traceDim: 20, numActions },
    async eval() {
      return { logits: baseLogits.slice(), value };
    },
    async evalBatch(_obs, _tr, n) {
      const logits = new Float32Array(n * numActions);
      for (let i = 0; i < n; i++) logits.set(baseLogits, i * numActions);
      return { logits, values: new Float32Array(n).fill(value) };
    },
    async dispose() {},
  };
}

function playMatchWithSimpleBots(
  seed: number,
  mode0: "random" | "heuristic",
  mode1: "random" | "heuristic"
): void {
  const rng = createSeededRng(seed);
  const state = new HanamikojiState({ startPlayerId: 0 });
  const events: [PovEvent[], PovEvent[]] = [[], []];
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
  let steps = 0;
  while (!state.isTerminal() && steps < 300) {
    steps += 1;
    if (state.roundNumber !== startedRound) {
      dealInitial();
      continue;
    }
    if (state.isChanceNode()) {
      const pre0 = state.hands[0].length;
      const pre1 = state.hands[1].length;
      const outcomes = state.chanceOutcomes();
      const cardIdx = outcomes[Math.floor(rng() * outcomes.length)][0];
      const drawnCard = CARDS[cardIdx];
      state.applyAction(cardIdx);
      const actualDrawer: 0 | 1 | -1 =
        state.hands[0].length > pre0 ? 0 : state.hands[1].length > pre1 ? 1 : -1;
      if (actualDrawer === 0 || actualDrawer === 1) {
        events[actualDrawer].push({ kind: "pov_draw", card: drawnCard });
        events[1 - actualDrawer].push({ kind: "opp_draw" });
      }
      continue;
    }

    const actor = state.currentPlayer();
    const opp = 1 - actor;
    const povState = buildPovStateFromEvents(actor, events[actor]);
    const actionId = pickSimpleBotAction(povState, actor === 0 ? mode0 : mode1, rng);
    const legal = state.legalActions(actor);
    expect(legal).toContain(actionId);

    const { actionType } = decodeAction(actionId);
    events[actor].push({ kind: "pov_action", actionId });
    if (actionType === ActionType.SECRET) {
      events[opp].push({ kind: "opp_secret" });
    } else if (actionType === ActionType.DISCARD) {
      events[opp].push({ kind: "opp_discard" });
    } else {
      events[opp].push({ kind: "opp_public_action", actionId });
    }
    state.applyAction(actionId);
  }
  expect(state.isTerminal()).toBe(true);
}

describe("bot variants", () => {
  it("samples action types uniformly for random bot (no COMPETITION dominance)", () => {
    const rng = createSeededRng(42);
    const evs: PovEvent[] = [
      {
        kind: "round_start",
        roundNumber: 0,
        startPlayerId: 0,
        favor: [0, 0, 0, 0, 0, 0, 0],
        botHand: ["A", "B", "C", "D", "E", "F"],
      },
      { kind: "pov_draw", card: "G" },
    ];
    const povState = buildPovStateFromEvents(0, evs);
    const counts = new Map<ActionType, number>();
    const N = 400;
    for (let i = 0; i < N; i++) {
      const a = pickSimpleBotAction(povState, "random", rng);
      const { actionType } = decodeAction(a);
      counts.set(actionType, (counts.get(actionType) ?? 0) + 1);
    }
    for (const t of [
      ActionType.SECRET,
      ActionType.DISCARD,
      ActionType.GIFT,
      ActionType.COMPETITION,
    ]) {
      const c = counts.get(t) ?? 0;
      expect(c).toBeGreaterThan(60);
      expect(c).toBeLessThan(140);
    }
  });

  it("plays complete legal matches for random and heuristic bots from POVState", () => {
    for (let seed = 0; seed < 5; seed++) {
      playMatchWithSimpleBots(seed, "heuristic", "random");
      playMatchWithSimpleBots(seed + 100, "random", "heuristic");
    }
  });

  it("detects zero-choice Gift and Competition actions accurately", () => {
    expect(isNoChoiceOfferAction(encodeAction(ActionType.GIFT, ["G", "G", "G"]))).toBe(true);
    expect(isNoChoiceOfferAction(encodeAction(ActionType.GIFT, ["F", "F", "G"]))).toBe(false);
    expect(isNoChoiceOfferAction(encodeAction(ActionType.COMPETITION, ["AABB"]))).toBe(false);
    expect(isNoChoiceOfferAction(encodeAction(ActionType.COMPETITION, ["ABAB"]))).toBe(true);
    expect(isNoChoiceOfferAction(encodeAction(ActionType.COMPETITION, ["GGGG"]))).toBe(true);
    expect(isNoChoiceOfferAction(encodeAction(ActionType.SECRET, ["A"]))).toBe(false);
  });

  it("computes antisymmetric, bounded value biases", () => {
    const s = new HanamikojiState({ startPlayerId: 0 });
    s.influences[0] = [2, 1, 0, 0, 0, 2, 3];
    s.influences[1] = [0, 0, 1, 0, 0, 1, 0];
    s.secrets[0] = "G";
    s.secrets[1] = "C";

    const hi0 = computeValueBias(s, 0, "high_cards");
    const hi1 = computeValueBias(s, 1, "high_cards");
    expect(hi0).toBeCloseTo(-hi1, 12);
    expect(hi0).toBeGreaterThan(0);
    expect(Math.abs(hi0)).toBeLessThanOrEqual(1);

    const lo0 = computeValueBias(s, 0, "low_cards");
    const lo1 = computeValueBias(s, 1, "low_cards");
    expect(lo0).toBeCloseTo(-lo1, 12);
    expect(lo0).toBeGreaterThan(0);
    expect(Math.abs(lo0)).toBeLessThanOrEqual(1);
  });

  it("scores Aggressive and Defensive round boundaries with opposite signs", () => {
    const s = new HanamikojiState({ startPlayerId: 0 }); // non-terminal
    const aggP0 = evaluateRoundBoundary(s, 0, 0.2, "aggressive");
    const defP0 = evaluateRoundBoundary(s, 0, -0.2, "defensive");
    expect(aggP0).toBeLessThan(-0.5);
    expect(defP0).toBeGreaterThan(0.3);

    // For pov=1, result is negated into player-0 perspective.
    const aggP1 = evaluateRoundBoundary(s, 1, 0.2, "aggressive");
    expect(aggP1).toBeCloseTo(-aggP0, 12);
  });

  it("applies temperature + epsilon sampling at 0 sims while keeping T=0 deterministic", async () => {
    const s = new HanamikojiState({ startPlayerId: 0 });
    s.dealingDone = true;
    s.isDrawing = false;
    s.activeHuman = 0;
    s.hands[0] = ["A", "B", "C", "D", "E", "F", "G"];
    s.hands[1] = ["A", "B", "C", "D", "E", "F"];
    const legal = s.legalActions(0);
    const preferred = legal[0];
    const model = makeConstantModel({ [preferred]: 6 });
    const tracker = new TraceTracker();

    for (let seed = 0; seed < 10; seed++) {
      const det = await ismctsSearch({
        state: s,
        pov: 0,
        tracker,
        pendingGift: null,
        pendingComp: null,
        model,
        config: { simulations: 0, temperature: 0, policyEpsilon: 0, rngSeed: seed },
      });
      expect(det.action).toBe(preferred);
    }

    const picked = new Set<number>();
    for (let seed = 0; seed < 30; seed++) {
      const res = await ismctsSearch({
        state: s,
        pov: 0,
        tracker,
        pendingGift: null,
        pendingComp: null,
        model,
        config: { simulations: 0, temperature: 2.0, policyEpsilon: 0.4, rngSeed: seed },
      });
      picked.add(res.action);
    }
    expect(picked.size).toBeGreaterThan(1);
  });

  it("prefers zero-choice Gift/Competition when preferNoChoice is enabled", async () => {
    const s = new HanamikojiState({ startPlayerId: 0 });
    s.dealingDone = true;
    s.isDrawing = false;
    s.activeHuman = 0;
    s.hands[0] = ["G", "G", "G", "A", "B"];
    s.hands[1] = ["C", "D", "E", "F"];
    const noChoiceGift = encodeAction(ActionType.GIFT, ["G", "G", "G"]);
    const highLogitOther = encodeAction(ActionType.SECRET, ["A"]);
    const model = makeConstantModel({ [highLogitOther]: 10, [noChoiceGift]: -5 });

    const res = await ismctsSearch({
      state: s,
      pov: 0,
      tracker: new TraceTracker(),
      pendingGift: null,
      pendingComp: null,
      model,
      config: { simulations: 0, temperature: 0, preferNoChoice: true },
    });
    expect(res.action).toBe(noChoiceGift);
  });
});
