import {
  ActionType,
  CARD_TO_IDX,
  DECK_COUNTS_INIT,
  decodeAction,
  NUM_GEISHAS,
} from "../core/constants";
import type { HanamikojiState } from "../core/engine";
import { fillObs80, OBS_DIM } from "../core/encoders/v2_80d";
import {
  type PendingComp,
  type PendingGift,
  redactOppPrivateTracker,
  sanitizeTrace,
  stepTrackerChance,
  stepTrackerPlayer,
  type TraceTracker,
} from "../core/history";
import {
  determinize,
  enumerateWorlds,
  sampleWorlds,
  worldDealPrior,
} from "../core/pbs";
import { maskedResponseIds } from "../core/responseMask";
import {
  computeFullChainBelief,
  maskedSoftmaxFloat64,
  type OppStep,
} from "./beliefChain";
import type { ModelRunner } from "./modelRunner";

export type BeliefMode = "exact_uniform" | "full_chain" | "prior";
export type ValueBiasKind = "none" | "high_cards" | "low_cards";
export type RoundEndMode = "standard" | "aggressive" | "defensive";

export interface ISMCTSConfig {
  simulations: number;
  cPuct: number;
  beliefMode: BeliefMode;
  maxWorlds: number;
  maxHands: number;
  maxZPerWorld: number;
  temperature: number;
  policyEpsilon?: number;
  preferNoChoice?: boolean;
  valueBias?: ValueBiasKind;
  valueBiasWeight?: number;
  roundEndMode?: RoundEndMode;
  likelihoodFloor: number;
  useResponseMask: boolean;
  rngSeed?: number;
}

export const DEFAULT_ISMCTS_CONFIG: ISMCTSConfig = {
  simulations: 200,
  cPuct: 1.5,
  beliefMode: "full_chain",
  maxWorlds: 20_000,
  maxHands: 256,
  maxZPerWorld: 28,
  temperature: 0,
  policyEpsilon: 0,
  preferNoChoice: false,
  valueBias: "none",
  valueBiasWeight: 0.45,
  roundEndMode: "standard",
  likelihoodFloor: 1e-4,
  useResponseMask: false,
};

/** True when a Gift offers 3 identical cards or a Competition splits into two identical pairs. */
export function isNoChoiceOfferAction(actionId: number): boolean {
  const { actionType, choices } = decodeAction(actionId);
  if (actionType === ActionType.GIFT) {
    return choices[0] === choices[1] && choices[1] === choices[2];
  }
  if (actionType === ActionType.COMPETITION) {
    if (choices.length !== 4) return false;
    const left = [choices[0], choices[1]].sort().join("");
    const right = [choices[2], choices[3]].sort().join("");
    return left === right;
  }
  return false;
}

const HIGH_CARD_WEIGHTS: readonly number[] = [0, 0, 0, 0, 0, 0.5, 1.0];
const LOW_CARD_WEIGHTS: readonly number[] = [1.0, 1.0, 1.0, 0, 0, 0, 0];

/**
 * Symmetric, zero-sum heuristic bias in [-1, 1] from `player`'s perspective:
 *   computeValueBias(s, 0, kind) === -computeValueBias(s, 1, kind)
 */
export function computeValueBias(
  state: HanamikojiState,
  player: number,
  kind: ValueBiasKind
): number {
  if (kind === "none") return 0;
  const weights = kind === "high_cards" ? HIGH_CARD_WEIGHTS : LOW_CARD_WEIGHTS;
  const opp = 1 - player;
  const secP = state.secrets[player] !== null ? CARD_TO_IDX[state.secrets[player]!] : -1;
  const secO = state.secrets[opp] !== null ? CARD_TO_IDX[state.secrets[opp]!] : -1;

  let diff = 0;
  let denom = 0;
  for (let i = 0; i < NUM_GEISHAS; i++) {
    const w = weights[i];
    if (w <= 0) continue;
    const cntP = state.influences[player][i] + (secP === i ? 1 : 0);
    const cntO = state.influences[opp][i] + (secO === i ? 1 : 0);
    diff += w * (cntP - cntO);
    denom += w * DECK_COUNTS_INIT[i];
  }
  if (denom <= 0) return 0;
  const val = diff / denom;
  return val < -1 ? -1 : val > 1 ? 1 : val;
}

/**
 * Round-boundary reward (in player-0 perspective) for Aggressive / Defensive personas.
 */
export function evaluateRoundBoundary(
  state: HanamikojiState,
  pov: number,
  vNextPov: number,
  mode: RoundEndMode
): number {
  if (state.isTerminal()) return state.returns()[0];
  let vPov: number;
  if (mode === "aggressive") {
    vPov = -0.75 + 0.25 * vNextPov;
  } else if (mode === "defensive") {
    vPov = 0.45 + 0.25 * vNextPov;
  } else {
    vPov = vNextPov;
  }
  const clamped = vPov < -1 ? -1 : vPov > 1 ? 1 : vPov;
  return pov === 0 ? clamped : -clamped;
}

function maskedSoftmaxWithTemp(
  logits: Float32Array,
  offset: number,
  legal: readonly number[],
  temperature: number
): Float64Array {
  const n = legal.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  const invT = 1 / temperature;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const z = logits[offset + legal[i]] * invT;
    if (z > maxZ) maxZ = z;
  }
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const e = Math.exp(logits[offset + legal[i]] * invT - maxZ);
    out[i] = e;
    sum += e;
  }
  if (sum <= 0) {
    out.fill(1 / n);
    return out;
  }
  for (let i = 0; i < n; i++) out[i] /= sum;
  return out;
}

function clamp1(x: number): number {
  return x < -1 ? -1 : x > 1 ? 1 : x;
}

export interface ISMCTSResult {
  action: number;
  legalActions: number[];
  visitProbs: Float32Array;
  visits: Int32Array;
  qValues: Float32Array;
  rootValue: number;
  nEnumWorlds: number;
  beliefMs: number;
  searchMs: number;
}

export interface ISMCTSProgress {
  phase: "belief" | "search";
  done: number;
  total: number;
}

class SearchNode {
  readonly player: number;
  visits = 0;
  children = new Map<number, SearchNode>();
  edgeVisits = new Map<number, number>();
  edgeAvail = new Map<number, number>();
  edgeW = new Map<number, number>();

  constructor(player: number) {
    this.player = player;
  }
}

/** Deterministic PRNG (Mulberry32) for reproducible tests and optional seeded play. */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function legalWithOptionalMask(
  state: HanamikojiState,
  player: number,
  useResponseMask: boolean
): number[] {
  let legal = state.legalActions(player);
  if (useResponseMask && legal.length > 1) {
    const forbidden = maskedResponseIds(state);
    if (forbidden.length > 0) {
      const forbidSet = new Set(forbidden);
      const filtered = legal.filter((a) => !forbidSet.has(a));
      if (filtered.length > 0) legal = filtered;
    }
  }
  return legal;
}

function selectActionPuct(
  node: SearchNode,
  legal: readonly number[],
  priors: Float64Array,
  cPuct: number
): number {
  let bestA = legal[0];
  let bestScore = -1e30;
  for (let i = 0; i < legal.length; i++) {
    const a = legal[i];
    const nSa = node.edgeVisits.get(a) ?? 0;
    const nAv = node.edgeAvail.get(a) ?? 0;
    const q = nSa > 0 ? (node.edgeW.get(a) ?? 0) / nSa : 0;
    const u = (cPuct * priors[i] * Math.sqrt(nAv > 1 ? nAv : 1)) / (1 + nSa);
    const score = q + u;
    if (score > bestScore) {
      bestScore = score;
      bestA = a;
    }
  }
  return bestA;
}

function sampleWeightedIndex(probs: Float64Array, rng: () => number): number {
  const r = rng();
  let cum = 0;
  for (let i = 0; i < probs.length; i++) {
    cum += probs[i];
    if (r < cum) return i;
  }
  return probs.length - 1;
}

function pickActionFromVisits(
  legal: readonly number[],
  visits: Int32Array,
  temperature: number,
  rng: () => number
): { action: number; visitProbs: Float32Array } {
  const n = legal.length;
  let total = 0;
  for (let i = 0; i < n; i++) total += visits[i];

  const probs = new Float32Array(n);
  if (total <= 0) {
    probs.fill(1 / n);
  } else {
    for (let i = 0; i < n; i++) probs[i] = visits[i] / total;
  }

  if (temperature <= 1e-6) {
    let maxV = -1;
    const bestIdxs: number[] = [];
    for (let i = 0; i < n; i++) {
      if (visits[i] > maxV) {
        maxV = visits[i];
        bestIdxs.length = 0;
        bestIdxs.push(i);
      } else if (visits[i] === maxV) {
        bestIdxs.push(i);
      }
    }
    const chosen = bestIdxs[Math.floor(rng() * bestIdxs.length)];
    return { action: legal[chosen], visitProbs: probs };
  }

  if (total <= 0) {
    return { action: legal[Math.floor(rng() * n)], visitProbs: probs };
  }
  const scaled = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = visits[i] > 0 ? Math.pow(visits[i], 1 / temperature) : 0;
    scaled[i] = v;
    sum += v;
  }
  if (sum <= 0) {
    return { action: legal[Math.floor(rng() * n)], visitProbs: probs };
  }
  for (let i = 0; i < n; i++) scaled[i] /= sum;
  return { action: legal[sampleWeightedIndex(scaled, rng)], visitProbs: probs };
}

function advanceChanceNodes(
  state: HanamikojiState,
  tracker: TraceTracker,
  dealingWasActive: boolean,
  pendingGift: PendingGift,
  pendingComp: PendingComp,
  rng: () => number
): { dealingWasActive: boolean; pendingGift: PendingGift; pendingComp: PendingComp } {
  let dActive = dealingWasActive;
  let pGift = pendingGift;
  let pComp = pendingComp;
  while (!state.isTerminal() && state.isChanceNode()) {
    const outcomes = state.chanceOutcomes();
    const r = rng();
    let cum = 0;
    let chosen = outcomes[outcomes.length - 1][0];
    for (let i = 0; i < outcomes.length; i++) {
      cum += outcomes[i][1];
      if (r < cum) {
        chosen = outcomes[i][0];
        break;
      }
    }
    const next = stepTrackerChance(state, chosen, tracker, dActive, pGift, pComp);
    dActive = next.dealingWasActive;
    pGift = next.pendingGift;
    pComp = next.pendingComp;
  }
  return { dealingWasActive: dActive, pendingGift: pGift, pendingComp: pComp };
}

function cacheKey(obs: Float32Array, trace: Float32Array, seqLen: number): string {
  // Exact float32 bit key via integer views (no rounding/collisions).
  const obsU32 = new Uint32Array(obs.buffer, obs.byteOffset, obs.length);
  let key = `${seqLen}|`;
  for (let i = 0; i < obsU32.length; i++) key += obsU32[i].toString(36) + ",";
  if (seqLen > 0) {
    const trLen = seqLen * 20;
    const trU32 = new Uint32Array(trace.buffer, trace.byteOffset, Math.min(trLen, trace.length));
    key += "|";
    for (let i = 0; i < trU32.length; i++) key += trU32[i].toString(36) + ",";
  }
  return key;
}

export interface ISMCTSSearchOptions {
  state: HanamikojiState;
  pov: number;
  tracker: TraceTracker;
  pendingGift: PendingGift;
  pendingComp: PendingComp;
  model: ModelRunner;
  config: Partial<ISMCTSConfig>;
  oppSteps?: readonly OppStep[];
  onProgress?: (progress: ISMCTSProgress) => void;
}

export async function ismctsSearch(options: ISMCTSSearchOptions): Promise<ISMCTSResult> {
  const cfg: ISMCTSConfig = { ...DEFAULT_ISMCTS_CONFIG, ...options.config };
  const { state, pov, tracker, pendingGift, pendingComp, model, oppSteps, onProgress } = options;
  const rng = cfg.rngSeed !== undefined ? createSeededRng(cfg.rngSeed) : Math.random;

  const legal = legalWithOptionalMask(state, pov, cfg.useResponseMask);
  if (legal.length === 1) {
    return {
      action: legal[0],
      legalActions: legal,
      visitProbs: Float32Array.from([1]),
      visits: Int32Array.from([1]),
      qValues: Float32Array.from([0]),
      rootValue: 0,
      nEnumWorlds: 0,
      beliefMs: 0,
      searchMs: 0,
    };
  }

  const tRoot0 = performance.now();
  const rootObs = fillObs80(state, pov, new Float32Array(OBS_DIM));
  const rootTraceLen = tracker.length;
  const rootTrace = sanitizeTrace(tracker.toTrace(pov), rootTraceLen);
  const rootEval = await model.eval(rootObs, rootTrace, rootTraceLen);
  const rootPriors = maskedSoftmaxFloat64(rootEval.logits, 0, legal);
  const rootNetVal = rootEval.value;

  // Policy-only preset (0 simulations): optional no-choice filter + true temp + epsilon mix.
  if (cfg.simulations <= 0) {
    const eps = cfg.policyEpsilon ?? 0;
    const temp = cfg.temperature;
    const noChoiceIdxs: number[] = [];
    if (cfg.preferNoChoice) {
      for (let i = 0; i < legal.length; i++) {
        if (isNoChoiceOfferAction(legal[i])) noChoiceIdxs.push(i);
      }
    }
    const candIdxs = noChoiceIdxs.length > 0 ? noChoiceIdxs : legal.map((_, i) => i);
    const candActions = candIdxs.map((i) => legal[i]);

    let action = candActions[0];
    if (temp <= 1e-6 && eps <= 0) {
      let bestP = -1;
      for (const idx of candIdxs) {
        if (rootPriors[idx] > bestP) {
          bestP = rootPriors[idx];
          action = legal[idx];
        }
      }
    } else {
      const probs =
        temp > 1e-6
          ? maskedSoftmaxWithTemp(rootEval.logits, 0, candActions, temp)
          : (() => {
              const p = new Float64Array(candActions.length);
              let best = 0;
              for (let i = 1; i < candIdxs.length; i++) {
                if (rootPriors[candIdxs[i]] > rootPriors[candIdxs[best]]) best = i;
              }
              p[best] = 1;
              return p;
            })();
      if (eps > 0) {
        const u = eps / candActions.length;
        for (let i = 0; i < probs.length; i++) probs[i] = (1 - eps) * probs[i] + u;
      }
      action = candActions[sampleWeightedIndex(probs, rng)];
    }
    const visitProbs = new Float32Array(legal.length);
    for (let i = 0; i < legal.length; i++) visitProbs[i] = rootPriors[i];
    return {
      action,
      legalActions: legal,
      visitProbs,
      visits: new Int32Array(legal.length),
      qValues: new Float32Array(legal.length).fill(rootNetVal),
      rootValue: rootNetVal,
      nEnumWorlds: 0,
      beliefMs: 0,
      searchMs: performance.now() - tRoot0,
    };
  }

  // Build belief distribution over exact enumerated opponent worlds.
  const tBelief0 = performance.now();
  const worlds = enumerateWorlds(state, pov, cfg.maxWorlds);
  const nEnum = worlds.length;
  let wProbs: Float64Array | null = null;
  if (nEnum > 0) {
    if (cfg.beliefMode === "full_chain") {
      wProbs = await computeFullChainBelief({
        state,
        pov,
        worlds,
        model,
        likelihoodFloor: cfg.likelihoodFloor,
        maxZPerWorld: cfg.maxZPerWorld,
        maxHandsPerStep: cfg.maxHands,
        oppSteps,
        onStepProgress: (done, total) => onProgress?.({ phase: "belief", done, total }),
      });
    } else if (cfg.beliefMode === "prior") {
      wProbs = worldDealPrior(state, pov, worlds);
    } else {
      wProbs = new Float64Array(nEnum).fill(1 / nEnum);
    }
  }
  const beliefMs = performance.now() - tBelief0;

  // Build cumulative CDF for O(log n) or fast linear world sampling.
  let wCdf: Float64Array | null = null;
  if (wProbs !== null) {
    wCdf = new Float64Array(nEnum);
    let cum = 0;
    for (let i = 0; i < nEnum; i++) {
      cum += wProbs[i];
      wCdf[i] = cum;
    }
    wCdf[nEnum - 1] = 1;
  }

  const sampleWorldIdx = (): number => {
    const r = rng();
    let lo = 0;
    let hi = nEnum - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (wCdf![mid] < r) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const tSearch0 = performance.now();
  const root = new SearchNode(pov);
  const rootRoundNumber = state.roundNumber;
  const valueBiasKind: ValueBiasKind = cfg.valueBias ?? "none";
  const valueBiasWeight = cfg.valueBiasWeight ?? 0.45;
  const roundEndMode: RoundEndMode = cfg.roundEndMode ?? "standard";
  const safeRootTracker = redactOppPrivateTracker(tracker, pov);
  const rootKey = cacheKey(rootObs, rootTrace, rootTraceLen);
  const evalCache = new Map<string, Float32Array>([[rootKey, rootEval.logits]]);
  const valCache = new Map<string, number>([[rootKey, rootNetVal]]);
  const obsScratch = new Float32Array(OBS_DIM);

  const scoreLeafVP0 = (sLeaf: HanamikojiState, nextP: number, rawVNext: number): number => {
    const bias =
      valueBiasKind !== "none" ? computeValueBias(sLeaf, nextP, valueBiasKind) * valueBiasWeight : 0;
    const adjVNext = bias !== 0 ? clamp1(rawVNext + bias) : rawVNext;
    if (roundEndMode !== "standard" && sLeaf.roundNumber > rootRoundNumber) {
      const vPov = nextP === pov ? adjVNext : -adjVNext;
      return evaluateRoundBoundary(sLeaf, pov, vPov, roundEndMode);
    }
    return nextP === 0 ? adjVNext : -adjVNext;
  };

  const progressInterval = Math.max(16, Math.floor(cfg.simulations / 8));

  for (let sim = 0; sim < cfg.simulations; sim++) {
    let sCur: HanamikojiState;
    if (nEnum > 0 && wCdf !== null) {
      sCur = determinize(state, pov, worlds[sampleWorldIdx()]);
    } else {
      const sampled = sampleWorlds(state, pov, 1, rng);
      sCur = sampled.length > 0 ? determinize(state, pov, sampled[0]) : state.clone();
    }

    const trCur = safeRootTracker.clone();
    let dActive = !sCur.dealingDone;
    let pGift: PendingGift = pendingGift ? [pendingGift[0], [...pendingGift[1]]] : null;
    let pComp: PendingComp = pendingComp
      ? [pendingComp[0], [...pendingComp[1]], [...pendingComp[2]]]
      : null;

    let node = root;
    const path: Array<[SearchNode, number]> = [];
    let leafVP0 = 0;

    while (true) {
      if (sCur.isTerminal()) {
        leafVP0 = sCur.returns()[0];
        break;
      }

      const pCur = sCur.currentPlayer();
      let legCur: number[];
      let priorsCur: Float64Array;

      if (node === root) {
        legCur = legal;
        priorsCur = rootPriors;
      } else {
        legCur = legalWithOptionalMask(sCur, pCur, cfg.useResponseMask);
        fillObs80(sCur, pCur, obsScratch);
        const trLen = trCur.length;
        const trSan = sanitizeTrace(trCur.toTrace(pCur), trLen);
        const ckey = cacheKey(obsScratch, trSan, trLen);
        let cachedLogits = evalCache.get(ckey);
        if (cachedLogits === undefined) {
          const res = await model.eval(obsScratch, trSan, trLen);
          cachedLogits = res.logits;
          evalCache.set(ckey, cachedLogits);
          valCache.set(ckey, res.value);
        }
        priorsCur = maskedSoftmaxFloat64(cachedLogits, 0, legCur);
      }

      for (let i = 0; i < legCur.length; i++) {
        const a = legCur[i];
        node.edgeAvail.set(a, (node.edgeAvail.get(a) ?? 0) + 1);
      }

      const chosenA = selectActionPuct(node, legCur, priorsCur, cfg.cPuct);
      path.push([node, chosenA]);

      const afterPlayer = stepTrackerPlayer(sCur, pCur, chosenA, trCur, pGift, pComp);
      const afterChance = advanceChanceNodes(
        sCur,
        trCur,
        afterPlayer.dealingWasActive,
        afterPlayer.pendingGift,
        afterPlayer.pendingComp,
        rng
      );
      dActive = afterChance.dealingWasActive;
      pGift = afterChance.pendingGift;
      pComp = afterChance.pendingComp;
      void dActive;

      const child = node.children.get(chosenA);
      const crossedRound = roundEndMode !== "standard" && sCur.roundNumber > rootRoundNumber;
      if (child === undefined || crossedRound) {
        if (sCur.isTerminal()) {
          leafVP0 = sCur.returns()[0];
          if (child === undefined) node.children.set(chosenA, new SearchNode(-1));
        } else {
          const nextP = sCur.currentPlayer();
          if (child === undefined) node.children.set(chosenA, new SearchNode(nextP));
          fillObs80(sCur, nextP, obsScratch);
          const trLen = trCur.length;
          const trSan = sanitizeTrace(trCur.toTrace(nextP), trLen);
          const lkey = cacheKey(obsScratch, trSan, trLen);
          let vNext = valCache.get(lkey);
          if (vNext === undefined) {
            const res = await model.eval(obsScratch, trSan, trLen);
            evalCache.set(lkey, res.logits);
            vNext = res.value;
            valCache.set(lkey, vNext);
          }
          leafVP0 = scoreLeafVP0(sCur, nextP, vNext);
        }
        break;
      }

      node = child;
    }

    root.visits += 1;
    for (let i = 0; i < path.length; i++) {
      const [par, act] = path[i];
      par.edgeVisits.set(act, (par.edgeVisits.get(act) ?? 0) + 1);
      const vPar = par.player === 0 ? leafVP0 : -leafVP0;
      par.edgeW.set(act, (par.edgeW.get(act) ?? 0) + vPar);
    }

    if ((sim + 1) % progressInterval === 0 || sim + 1 === cfg.simulations) {
      onProgress?.({ phase: "search", done: sim + 1, total: cfg.simulations });
    }
  }

  const visits = new Int32Array(legal.length);
  const qValues = new Float32Array(legal.length);
  let totalVisits = 0;
  for (let i = 0; i < legal.length; i++) {
    const a = legal[i];
    const v = root.edgeVisits.get(a) ?? 0;
    visits[i] = v;
    totalVisits += v;
    qValues[i] = v > 0 ? (root.edgeW.get(a) ?? 0) / v : rootNetVal;
  }

  let { action, visitProbs } = pickActionFromVisits(legal, visits, cfg.temperature, rng);
  if (cfg.preferNoChoice) {
    const noChoiceLegal: number[] = [];
    const noChoiceVisits: number[] = [];
    for (let i = 0; i < legal.length; i++) {
      if (isNoChoiceOfferAction(legal[i])) {
        noChoiceLegal.push(legal[i]);
        noChoiceVisits.push(visits[i]);
      }
    }
    if (noChoiceLegal.length > 0) {
      action = pickActionFromVisits(
        noChoiceLegal,
        Int32Array.from(noChoiceVisits),
        cfg.temperature,
        rng
      ).action;
    }
  }
  let rootValue = rootNetVal;
  if (totalVisits > 0) {
    rootValue = 0;
    for (let i = 0; i < legal.length; i++) rootValue += visitProbs[i] * qValues[i];
  }

  return {
    action,
    legalActions: legal,
    visitProbs,
    visits,
    qValues,
    rootValue,
    nEnumWorlds: nEnum,
    beliefMs,
    searchMs: performance.now() - tSearch0,
  };
}
