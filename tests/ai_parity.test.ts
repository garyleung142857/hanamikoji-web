import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as ort from "onnxruntime-web";
import { computeFullChainBelief } from "../src/ai/beliefChain";
import { ismctsSearch } from "../src/ai/ismcts";
import {
  createOrtModelRunner,
  type ModelRegistry,
  type ModelRunner,
} from "../src/ai/modelRunner";
import { buildPovStateFromEvents, type PovEvent } from "../src/ai/povState";
import { ActionType, decodeAction, encodeAction } from "../src/core/constants";
import { HanamikojiState } from "../src/core/engine";
import { fillObs80 } from "../src/core/encoders/v2_80d";
import {
  reconstructTracker,
  redactOppPrivateTracker,
  sanitizeTrace,
} from "../src/core/history";
import { enumerateWorlds } from "../src/core/pbs";
import { channelLive, maskedResponseIds } from "../src/core/responseMask";

const rootDir = path.resolve(import.meta.dirname, "..");
const registry = JSON.parse(
  readFileSync(path.join(rootDir, "public", "models", "registry.json"), "utf-8")
) as ModelRegistry;
const spec = registry.models[0];
const onnxPath = path.join(rootDir, "public", spec.onnx_path);
const hasOnnx = existsSync(onnxPath);

interface PbsBeliefFixture {
  samples: Array<{
    seed: number;
    pov: number;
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
  const s = new HanamikojiState();
  for (const a of history) s.applyAction(a);
  return s;
}

function historyToPovEvents(history: readonly number[], pov: number): PovEvent[] {
  const s = new HanamikojiState();
  const events: PovEvent[] = [];
  let dealingWasActive = true;

  for (const action of history) {
    if (s.isTerminal()) break;
    if (s.isChanceNode()) {
      const pre0 = s.hands[0].length;
      const pre1 = s.hands[1].length;
      s.applyAction(action);
      const post0 = s.hands[0].length;
      const post1 = s.hands[1].length;
      const drew = post0 > pre0 ? 0 : post1 > pre1 ? 1 : -1;
      const dealingNow = !s.dealingDone;
      if (dealingWasActive && !dealingNow) {
        events.push({
          kind: "round_start",
          roundNumber: s.roundNumber,
          startPlayerId: s.startPlayerId,
          favor: s.favor.slice(),
          botHand: s.hands[pov].slice(),
        });
      } else if (!dealingNow && drew >= 0) {
        if (drew === pov) {
          const hand = s.hands[pov as 0 | 1];
          events.push({ kind: "pov_draw", card: hand[hand.length - 1] });
        } else {
          events.push({ kind: "opp_draw" });
        }
      }
      dealingWasActive = dealingNow;
      continue;
    }

    const actor = s.currentPlayer();
    if (actor === pov) {
      events.push({ kind: "pov_action", actionId: action });
    } else {
      const { actionType } = decodeAction(action);
      if (actionType === ActionType.SECRET) {
        events.push({ kind: "opp_secret" });
      } else if (actionType === ActionType.DISCARD) {
        events.push({ kind: "opp_discard" });
      } else {
        events.push({ kind: "opp_public_action", actionId: action });
      }
    }
    s.applyAction(action);
    dealingWasActive = !s.dealingDone;
  }

  return events;
}

describe("responseMask dead-channel dominance", () => {
  it("masks provably dominated RESPOND_GIFT option on a dead channel", () => {
    const s = new HanamikojiState();
    s.dealingDone = true;
    s.isDrawing = false;
    s.activeHuman = 0; // responder = P0
    // Opponent (P1) has 0 tokens left -> dead channel
    s.tokensUsed = [
      [true, true, true, false],
      [true, true, true, true],
    ];
    // P0 already secured G (3 vs 0, secret G -> 4 vs 0 out of 5) and A is lost (0 vs 2).
    // Gift offers [A, G, D]: taking G gives guaranteed-win+0, taking D improves D margin from 0 to +1!
    s.influences = [
      [0, 0, 0, 0, 0, 0, 3],
      [2, 0, 0, 0, 0, 0, 0],
    ];
    s.secrets = ["G", null];
    s.discards = [["B", "B"], null];
    s.giftChoices = ["A", "D", "G"];
    s.favor = [1, 0, 0, 0, 0, 0, -1];

    expect(channelLive(s, 0)).toBe(false);
    const masked = maskedResponseIds(s);
    const takeA = encodeAction(ActionType.RESPOND_GIFT, ["A"]);
    const takeD = encodeAction(ActionType.RESPOND_GIFT, ["D"]);
    const takeG = encodeAction(ActionType.RESPOND_GIFT, ["G"]);
    expect(masked).toContain(takeA);
    expect(masked).not.toContain(takeD);
    expect(masked).toContain(takeG);
  });
});

describe("POVState safety guards", () => {
  it("rejects private opponent actions passed as opp_public_action", () => {
    const ps = buildPovStateFromEvents(0, [
      {
        kind: "round_start",
        roundNumber: 0,
        startPlayerId: 1,
        favor: [0, 0, 0, 0, 0, 0, 0],
        botHand: ["A", "B", "C", "D", "E", "F"],
      },
      { kind: "opp_draw" },
    ]);
    const secretA = encodeAction(ActionType.SECRET, ["A"]);
    const discardAB = encodeAction(ActionType.DISCARD, ["A", "B"]);
    expect(() => ps.recordOppPublicAction(secretA)).toThrow(/must not pass actionId/);
    expect(() => ps.recordOppPublicAction(discardAB)).toThrow(/must not pass actionId/);
  });
});

describe.skipIf(!hasOnnx)("AI parity (full_chain, POVState, ISMCTS)", () => {
  let runner: ModelRunner;
  const fx = JSON.parse(
    readFileSync(path.join(rootDir, "tests", "fixtures", "pbs_belief.json"), "utf-8")
  ) as PbsBeliefFixture;

  beforeAll(async () => {
    runner = await createOrtModelRunner({
      ort,
      spec,
      modelSource: new Uint8Array(readFileSync(onnxPath)),
      wasmPaths: path.join(rootDir, "public", "ort") + "/",
      numThreads: 1,
    });
  });

  afterAll(async () => {
    await runner.dispose();
  });

  it("matches pbs_belief.json full_chain posterior within 1e-4 for all 4 samples", async () => {
    const worldKey = (h: ArrayLike<number>, s: ArrayLike<number>, d: ArrayLike<number>) =>
      `${Array.from(h).join(",")}|${Array.from(s).join(",")}|${Array.from(d).join(",")}`;

    let maxPostDiff = 0;
    for (const sample of fx.samples) {
      const state = replayHistory(sample.history);
      const worlds = enumerateWorlds(state, sample.pov, sample.max_worlds);
      const post = await computeFullChainBelief({
        state,
        pov: sample.pov,
        worlds,
        model: runner,
        likelihoodFloor: sample.likelihood_floor,
        maxZPerWorld: sample.max_z_per_world,
        maxHandsPerStep: sample.max_hands_per_step,
      });

      const expected = new Map<string, number>();
      for (const w of sample.worlds) {
        expected.set(worldKey(w.opp_hand, w.opp_secret, w.opp_discards), w.posterior);
      }

      let sampleDiff = 0;
      for (let i = 0; i < worlds.length; i++) {
        const key = worldKey(worlds[i].oppHand, worlds[i].oppSecret, worlds[i].oppDiscards);
        const d = Math.abs(post[i] - expected.get(key)!);
        if (d > sampleDiff) sampleDiff = d;
        maxPostDiff = Math.max(maxPostDiff, d);
      }
      console.log(`[pbs sample seed=${sample.seed} pov=${sample.pov} worlds=${sample.n_worlds}] maxDiff=${sampleDiff.toExponential(3)}`);
    }

    expect(maxPostDiff).toBeLessThan(1e-4);
  });

  it("POVState produces identical obs, redacted trace, and full_chain posterior without _full_history", async () => {
    for (const sample of fx.samples) {
      const refState = replayHistory(sample.history);
      const refWorlds = enumerateWorlds(refState, sample.pov, sample.max_worlds);
      const refPost = await computeFullChainBelief({
        state: refState,
        pov: sample.pov,
        worlds: refWorlds,
        model: runner,
        likelihoodFloor: sample.likelihood_floor,
        maxZPerWorld: sample.max_z_per_world,
        maxHandsPerStep: sample.max_hands_per_step,
      });

      const povEvents = historyToPovEvents(sample.history, sample.pov);
      const povState = buildPovStateFromEvents(sample.pov, povEvents);
      const template = povState.toTemplateState();

      expect(Array.from(fillObs80(template, sample.pov))).toEqual(
        Array.from(fillObs80(refState, sample.pov))
      );

      const refRedacted = redactOppPrivateTracker(reconstructTracker(refState), sample.pov);
      const refTrace = sanitizeTrace(refRedacted.toTrace(sample.pov), refRedacted.length);
      const povTrace = sanitizeTrace(povState.tracker.toTrace(sample.pov), povState.tracker.length);
      expect(Array.from(povTrace)).toEqual(Array.from(refTrace));

      const povWorlds = enumerateWorlds(template, sample.pov, sample.max_worlds);
      expect(povWorlds).toEqual(refWorlds);

      const povPost = await computeFullChainBelief({
        state: template,
        pov: sample.pov,
        worlds: povWorlds,
        model: runner,
        likelihoodFloor: sample.likelihood_floor,
        maxZPerWorld: sample.max_z_per_world,
        maxHandsPerStep: sample.max_hands_per_step,
        oppSteps: povState.buildOppSteps(),
      });

      let maxDiff = 0;
      for (let i = 0; i < povPost.length; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(povPost[i] - refPost[i]));
      }
      expect(maxDiff).toBeLessThan(1e-12);
    }
  });

  it("runs policy-only, exact_uniform, and full_chain ISMCTS cleanly from POVState", async () => {
    const sample = fx.samples[0];
    const povState = buildPovStateFromEvents(
      sample.pov,
      historyToPovEvents(sample.history, sample.pov)
    );
    const template = povState.toTemplateState();
    const oppSteps = povState.buildOppSteps();
    const legal = template.legalActions(sample.pov);

    const instant = await ismctsSearch({
      state: template,
      pov: sample.pov,
      tracker: povState.tracker,
      pendingGift: povState.pendingGift,
      pendingComp: povState.pendingComp,
      model: runner,
      oppSteps,
      config: { simulations: 0, rngSeed: 42 },
    });
    expect(legal).toContain(instant.action);

    const r200 = await ismctsSearch({
      state: template,
      pov: sample.pov,
      tracker: povState.tracker,
      pendingGift: povState.pendingGift,
      pendingComp: povState.pendingComp,
      model: runner,
      oppSteps,
      config: {
        simulations: 200,
        beliefMode: "full_chain",
        likelihoodFloor: 1e-4,
        maxWorlds: 20_000,
        maxHands: 256,
        rngSeed: 42,
      },
    });
    expect(legal).toContain(r200.action);
    expect(r200.nEnumWorlds).toBe(sample.n_worlds);
    const totalVisits = Array.from(r200.visits).reduce((a, b) => a + b, 0);
    expect(totalVisits).toBe(200);

    // Determinism check with identical rngSeed
    const r200b = await ismctsSearch({
      state: template,
      pov: sample.pov,
      tracker: povState.tracker,
      pendingGift: povState.pendingGift,
      pendingComp: povState.pendingComp,
      model: runner,
      oppSteps,
      config: {
        simulations: 200,
        beliefMode: "full_chain",
        likelihoodFloor: 1e-4,
        maxWorlds: 20_000,
        maxHands: 256,
        rngSeed: 42,
      },
    });
    expect(r200b.action).toBe(r200.action);
    expect(Array.from(r200b.visits)).toEqual(Array.from(r200.visits));

    const r600 = await ismctsSearch({
      state: template,
      pov: sample.pov,
      tracker: povState.tracker,
      pendingGift: povState.pendingGift,
      pendingComp: povState.pendingComp,
      model: runner,
      oppSteps,
      config: {
        simulations: 600,
        beliefMode: "full_chain",
        likelihoodFloor: 1e-4,
        maxWorlds: 20_000,
        maxHands: 256,
        rngSeed: 42,
      },
    });
    expect(legal).toContain(r600.action);

    console.log(
      `[timing sample0] worlds=${r200.nEnumWorlds} | ` +
        `200 sims: belief=${r200.beliefMs.toFixed(1)}ms search=${r200.searchMs.toFixed(1)}ms | ` +
        `600 sims: belief=${r600.beliefMs.toFixed(1)}ms search=${r600.searchMs.toFixed(1)}ms`
    );
  });
});
