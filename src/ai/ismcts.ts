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

export interface ISMCTSConfig {
  simulations: number;
  cPuct: number;
  beliefMode: BeliefMode;
  maxWorlds: number;
  maxHands: number;
  maxZPerWorld: number;
  temperature: number;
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
  likelihoodFloor: 1e-4,
  useResponseMask: false,
};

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

  // Policy-only preset (Instant): 0 simulations -> argmax over masked prior (or temp sample).
  if (cfg.simulations <= 0) {
    let action = legal[0];
    if (cfg.temperature <= 1e-6) {
      let bestP = -1;
      for (let i = 0; i < legal.length; i++) {
        if (rootPriors[i] > bestP) {
          bestP = rootPriors[i];
          action = legal[i];
        }
      }
    } else {
      action = legal[sampleWeightedIndex(rootPriors, rng)];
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
  const safeRootTracker = redactOppPrivateTracker(tracker, pov);
  const rootKey = cacheKey(rootObs, rootTrace, rootTraceLen);
  const evalCache = new Map<string, Float32Array>([[rootKey, rootEval.logits]]);
  const valCache = new Map<string, number>([[rootKey, rootNetVal]]);
  const obsScratch = new Float32Array(OBS_DIM);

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
      if (child === undefined) {
        if (sCur.isTerminal()) {
          leafVP0 = sCur.returns()[0];
          node.children.set(chosenA, new SearchNode(-1));
        } else {
          const nextP = sCur.currentPlayer();
          node.children.set(chosenA, new SearchNode(nextP));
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
          leafVP0 = nextP === 0 ? vNext : -vNext;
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

  const { action, visitProbs } = pickActionFromVisits(legal, visits, cfg.temperature, rng);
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
