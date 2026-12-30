import {
  ActionType,
  CARD_TO_IDX,
  CARDS,
  type Card,
  decodeAction,
  encodeAction,
  NUM_GEISHAS,
} from "../core/constants";
import { type HanamikojiState, makeReplayState } from "../core/engine";
import { fillObs80, MAX_SEQ_LEN, OBS_DIM } from "../core/encoders/v2_80d";
import {
  redactOppPrivateTracker,
  sanitizeTrace,
  stepTrackerChance,
  stepTrackerPlayer,
  TraceTracker,
  type TrackerStepState,
} from "../core/history";
import {
  determinize,
  type World,
  worldDealLogPrior,
  worldDealPrior,
} from "../core/pbs";
import type { ModelRunner } from "./modelRunner";

export interface RawOppStep {
  prefixState: HanamikojiState;
  oppSanTrace: Float32Array; // flat (seqLen * 20)
  oppSanTraceLen: number;
  publicAction: number | null; // strictly null for SECRET / DISCARD
  actionType: ActionType;
  drawsSoFar: number;
  secBefore: boolean;
  discBefore: boolean;
  pubAt: Int32Array; // length 7
}

export interface OppStep {
  prefixState: HanamikojiState;
  oppSanTrace: Float32Array; // flat (seqLen * 20)
  oppSanTraceLen: number;
  publicAction: number | null;
  actionType: ActionType;
  drawsAfter: number;
  secBefore: boolean;
  discBefore: boolean;
  secAtOrAfter: boolean;
  discAtOrAfter: boolean;
  pubAt: Int32Array; // length 7
  pubAfter: Int32Array; // length 7
}

export interface BeliefSummary {
  nWorlds: number;
  entropy: number;
  handMarginals: Float64Array; // length 7
  secretMarginals: Float64Array; // length 7
  discardMarginals: Float64Array; // length 7
  topHands: Array<[string, number]>;
}

const COMB_TABLE: number[][] = (() => {
  const maxN = 22;
  const tbl: number[][] = [];
  for (let n = 0; n <= maxN; n++) {
    const row = new Array<number>(n + 1).fill(0);
    row[0] = 1;
    row[n] = 1;
    for (let k = 1; k < n; k++) {
      row[k] = tbl[n - 1][k - 1] + tbl[n - 1][k];
    }
    tbl.push(row);
  }
  return tbl;
})();

function comb(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  return COMB_TABLE[n][k];
}

function cardsToCounts(cards: readonly string[]): Int32Array {
  const c = new Int32Array(NUM_GEISHAS);
  for (let i = 0; i < cards.length; i++) {
    const ch = cards[i];
    if (ch in CARD_TO_IDX) c[CARD_TO_IDX[ch as Card]] += 1;
  }
  return c;
}

function countsToStr(counts: ArrayLike<number>): string {
  let out = "";
  for (let i = 0; i < NUM_GEISHAS; i++) {
    const n = Math.round(counts[i]);
    if (n > 0) out += CARDS[i].repeat(n);
  }
  return out;
}

function vecKey(vec: ArrayLike<number>): string {
  return `${vec[0]},${vec[1]},${vec[2]},${vec[3]},${vec[4]},${vec[5]},${vec[6]}`;
}

export function maskedSoftmaxFloat64(
  logits: Float32Array,
  logitsOffset: number,
  legal: readonly number[]
): Float64Array {
  const n = legal.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  let maxV = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = logits[logitsOffset + legal[i]];
    if (v > maxV) maxV = v;
  }
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const e = Math.exp(logits[logitsOffset + legal[i]] - maxV);
    out[i] = e;
    sum += e;
  }
  for (let i = 0; i < n; i++) out[i] /= sum;
  return out;
}

export function makeRawOppStep(params: {
  prefixState: HanamikojiState;
  oppSanTrace: Float32Array;
  oppSanTraceLen: number;
  publicAction: number | null;
  actionType: ActionType;
  drawsSoFar: number;
  secBefore: boolean;
  discBefore: boolean;
  pubAt: Int32Array;
}): RawOppStep {
  return params;
}

export function buildOppSteps(
  roundRaw: readonly RawOppStep[],
  oppDrawsTotal: number,
  oppTokensUsed: readonly [boolean, boolean, boolean, boolean]
): OppStep[] {
  if (roundRaw.length === 0) return [];
  const steps: OppStep[] = [];
  const runningPubAfter = new Int32Array(NUM_GEISHAS);
  for (let i = roundRaw.length - 1; i >= 0; i--) {
    const info = roundRaw[i];
    steps.push({
      prefixState: info.prefixState,
      oppSanTrace: info.oppSanTrace,
      oppSanTraceLen: info.oppSanTraceLen,
      publicAction: info.publicAction,
      actionType: info.actionType,
      drawsAfter: oppDrawsTotal - info.drawsSoFar,
      secBefore: info.secBefore,
      discBefore: info.discBefore,
      secAtOrAfter: !info.secBefore && oppTokensUsed[0],
      discAtOrAfter: !info.discBefore && oppTokensUsed[1],
      pubAt: info.pubAt.slice(),
      pubAfter: runningPubAfter.slice(),
    });
    for (let g = 0; g < NUM_GEISHAS; g++) {
      runningPubAfter[g] += info.pubAt[g];
    }
  }
  steps.reverse();
  return steps;
}

/** Replay `state.history()` to extract current-round opponent steps (used for parity tests). */
export function extractCurrentRoundOppSteps(state: HanamikojiState, pov: number): OppStep[] {
  const hist = state.history();
  if (hist.length === 0) return [];
  const opp = 1 - pov;

  const replay = makeReplayState(state);
  const tracker = new TraceTracker();
  let stepState: TrackerStepState = {
    dealingWasActive: true,
    pendingGift: null,
    pendingComp: null,
  };
  let oppDrawsTotal = 0;
  let roundRaw: RawOppStep[] = [];

  for (const aid of hist) {
    if (replay.isTerminal()) break;
    if (replay.isChanceNode()) {
      const preOpp = replay.hands[opp].length;
      const wasDealing = stepState.dealingWasActive;
      stepState = stepTrackerChance(
        replay,
        aid,
        tracker,
        stepState.dealingWasActive,
        stepState.pendingGift,
        stepState.pendingComp
      );
      if (wasDealing && !stepState.dealingWasActive) {
        roundRaw = [];
        oppDrawsTotal = 0;
      } else if (!stepState.dealingWasActive && replay.hands[opp].length > preOpp) {
        oppDrawsTotal += 1;
      }
      continue;
    }

    const actor = replay.currentPlayer();
    if (actor === opp) {
      const prefix = replay.clone();
      const { actionType, choices } = decodeAction(aid);
      let pubAt: Int32Array = new Int32Array(NUM_GEISHAS);
      let publicAction: number | null = null;
      if (actionType === ActionType.GIFT || actionType === ActionType.COMPETITION) {
        pubAt = cardsToCounts(choices);
        publicAction = aid;
      } else if (
        actionType === ActionType.RESPOND_GIFT ||
        actionType === ActionType.RESPOND_COMPETITION
      ) {
        publicAction = aid;
      }
      const oppTr = redactOppPrivateTracker(tracker, pov);
      const traceLen = oppTr.length;
      const oppSanTrace = sanitizeTrace(oppTr.toTrace(opp), traceLen);
      roundRaw.push(
        makeRawOppStep({
          prefixState: prefix,
          oppSanTrace,
          oppSanTraceLen: traceLen,
          publicAction,
          actionType,
          drawsSoFar: oppDrawsTotal,
          secBefore: prefix.tokensUsed[opp][0],
          discBefore: prefix.tokensUsed[opp][1],
          pubAt,
        })
      );
    }

    stepState = stepTrackerPlayer(
      replay,
      actor,
      aid,
      tracker,
      stepState.pendingGift,
      stepState.pendingComp
    );
  }

  return buildOppSteps(roundRaw, oppDrawsTotal, state.tokensUsed[opp]);
}

function enumDrawMultisets(
  drawable: Int32Array,
  totalAvailable: Int32Array,
  k: number,
  maxZ = 28
): Array<[Int32Array, number]> {
  if (k <= 0) {
    return [[new Int32Array(NUM_GEISHAS), 1]];
  }
  let denomN = 0;
  let drawSum = 0;
  for (let i = 0; i < NUM_GEISHAS; i++) {
    denomN += totalAvailable[i];
    drawSum += drawable[i];
  }
  if (k > drawSum || k > denomN) return [];

  const out: Array<[Int32Array, number]> = [];
  const cur = new Int32Array(NUM_GEISHAS);

  const rec = (i: number, rem: number, num: number): void => {
    if (out.length >= maxZ) return;
    if (i === NUM_GEISHAS) {
      if (rem === 0) out.push([cur.slice(), num]);
      return;
    }
    const hi = drawable[i] < rem ? drawable[i] : rem;
    const ti = totalAvailable[i];
    for (let c = hi; c >= 0; c--) {
      cur[i] = c;
      rec(i + 1, rem - c, num * comb(ti, c));
      if (out.length >= maxZ) return;
    }
  };

  rec(0, k, 1);
  if (out.length === 0) return [];
  // Normalize exact integer numerators once (avoids double-rounding vs (num/denom)/sum).
  let sum = 0;
  for (let i = 0; i < out.length; i++) sum += out[i][1];
  if (sum > 0) {
    for (let i = 0; i < out.length; i++) out[i][1] /= sum;
  }
  return out;
}

export interface FullChainBeliefOptions {
  state: HanamikojiState;
  pov: number;
  worlds: readonly World[];
  model: ModelRunner;
  likelihoodFloor?: number;
  maxZPerWorld?: number;
  maxHandsPerStep?: number;
  oppSteps?: readonly OppStep[];
  onStepProgress?: (stepDone: number, totalSteps: number) => void;
}

interface WorldTerm {
  key: string;
  probZ: number;
  targetAct: number;
}

export async function computeFullChainBelief(
  options: FullChainBeliefOptions
): Promise<Float64Array> {
  const {
    state,
    pov,
    worlds,
    model,
    likelihoodFloor = 1e-4,
    maxZPerWorld = 28,
    maxHandsPerStep = 256,
    onStepProgress,
  } = options;

  const n = worlds.length;
  if (n === 0) return new Float64Array(0);

  const logWeights = worldDealLogPrior(state, pov, worlds);
  const steps = options.oppSteps ?? extractCurrentRoundOppSteps(state, pov);
  if (steps.length === 0) {
    return worldDealPrior(state, pov, worlds);
  }

  const opp = 1 - pov;
  const maxSeqLen = model.spec.max_seq_len || MAX_SEQ_LEN;
  const hasTrace = model.dims.traceDim > 0;
  const traceFlatPerSample = maxSeqLen * model.dims.traceDim;
  const numActions = model.dims.numActions;
  const obsScratch = new Float32Array(OBS_DIM);

  for (let si = 0; si < steps.length; si++) {
    const st = steps[si];
    const worldTerms: WorldTerm[][] = new Array(n);
    const uniqueMap = new Map<
      string,
      { h: Int32Array; s: Int32Array; d: Int32Array; mass: number }
    >();

    for (let wi = 0; wi < n; wi++) {
      const w = worlds[wi];
      const hNow = w.oppHand;
      const sNow = w.oppSecret;
      const dNow = w.oppDiscards;

      let targetAct: number | null = null;
      if (st.actionType === ActionType.SECRET) {
        const sStr = countsToStr(sNow);
        targetAct = sStr.length === 1 ? encodeAction(ActionType.SECRET, [sStr]) : null;
      } else if (st.actionType === ActionType.DISCARD) {
        const dStr = countsToStr(dNow);
        targetAct = dStr.length === 2 ? encodeAction(ActionType.DISCARD, dStr.split("")) : null;
      } else {
        targetAct = st.publicAction;
      }

      const sT = st.secBefore ? sNow : new Int32Array(NUM_GEISHAS);
      const dT = st.discBefore ? dNow : new Int32Array(NUM_GEISHAS);

      const mPool = new Int32Array(NUM_GEISHAS);
      const drawable = new Int32Array(NUM_GEISHAS);
      for (let g = 0; g < NUM_GEISHAS; g++) {
        let m = hNow[g] + st.pubAt[g] + st.pubAfter[g];
        if (st.secAtOrAfter) m += sNow[g];
        if (st.discAtOrAfter) m += dNow[g];
        mPool[g] = m;

        let req = st.pubAt[g];
        if (st.actionType === ActionType.SECRET) req += sNow[g];
        else if (st.actionType === ActionType.DISCARD) req += dNow[g];
        drawable[g] = m > req ? m - req : 0;
      }

      const zList = enumDrawMultisets(drawable, mPool, st.drawsAfter, maxZPerWorld);
      if (zList.length === 0 || targetAct === null) {
        worldTerms[wi] = [];
        continue;
      }

      const sKey = vecKey(sT);
      const dKey = vecKey(dT);
      const terms: WorldTerm[] = [];
      for (let zi = 0; zi < zList.length; zi++) {
        const [zVec, probZ] = zList[zi];
        const hT = new Int32Array(NUM_GEISHAS);
        for (let g = 0; g < NUM_GEISHAS; g++) hT[g] = mPool[g] - zVec[g];
        const key = `${vecKey(hT)}|${sKey}|${dKey}`;
        terms.push({ key, probZ, targetAct });
        const existing = uniqueMap.get(key);
        if (existing) {
          existing.mass += probZ;
        } else {
          uniqueMap.set(key, { h: hT, s: sT, d: dT, mass: probZ });
        }
      }
      worldTerms[wi] = terms;
    }

    if (uniqueMap.size === 0) {
      onStepProgress?.(si + 1, steps.length);
      continue;
    }

    const ranked = Array.from(uniqueMap.entries())
      .sort((a, b) => b[1].mass - a[1].mass)
      .slice(0, maxHandsPerStep);

    const bsz = ranked.length;
    const obsBatch = new Float32Array(bsz * OBS_DIM);
    const traceBatch = hasTrace ? new Float32Array(bsz * traceFlatPerSample) : undefined;
    const traceLens = hasTrace ? new Int32Array(bsz) : undefined;
    const legList: number[][] = new Array(bsz);

    const copyTraceLen = Math.min(st.oppSanTrace.length, traceFlatPerSample);
    for (let i = 0; i < bsz; i++) {
      const entry = ranked[i][1];
      const det = determinize(st.prefixState, pov, {
        oppHand: entry.h,
        oppSecret: entry.s,
        oppDiscards: entry.d,
      });
      fillObs80(det, opp, obsScratch);
      obsBatch.set(obsScratch, i * OBS_DIM);
      if (traceBatch && traceLens) {
        if (copyTraceLen > 0) {
          traceBatch.set(st.oppSanTrace.subarray(0, copyTraceLen), i * traceFlatPerSample);
        }
        traceLens[i] = Math.min(st.oppSanTraceLen, maxSeqLen);
      }
      legList[i] = det.legalActions(opp);
    }

    const { logits } = await model.evalBatch(obsBatch, traceBatch, bsz, traceLens);
    const probMap = new Map<string, Map<number, number>>();
    for (let i = 0; i < bsz; i++) {
      const key = ranked[i][0];
      const leg = legList[i];
      const rowMap = new Map<number, number>();
      if (leg.length > 0) {
        const probs = maskedSoftmaxFloat64(logits, i * numActions, leg);
        for (let li = 0; li < leg.length; li++) {
          const p = probs[li] > likelihoodFloor ? probs[li] : likelihoodFloor;
          rowMap.set(leg[li], p);
        }
      }
      probMap.set(key, rowMap);
    }

    for (let wi = 0; wi < n; wi++) {
      const terms = worldTerms[wi];
      if (terms.length === 0) continue;
      let margL = 0;
      for (let ti = 0; ti < terms.length; ti++) {
        const t = terms[ti];
        const rowMap = probMap.get(t.key);
        const pA = rowMap ? (rowMap.get(t.targetAct) ?? likelihoodFloor) : likelihoodFloor;
        margL += t.probZ * pA;
      }
      logWeights[wi] += Math.log(margL > likelihoodFloor ? margL : likelihoodFloor);
    }

    onStepProgress?.(si + 1, steps.length);
  }

  let maxLw = -Infinity;
  for (let i = 0; i < n; i++) {
    if (logWeights[i] > maxLw) maxLw = logWeights[i];
  }
  const weights = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.exp(logWeights[i] - maxLw);
    weights[i] = w;
    sum += w;
  }
  if (sum <= 0) return worldDealPrior(state, pov, worlds);
  for (let i = 0; i < n; i++) weights[i] /= sum;
  return weights;
}

export function summarizeBelief(
  worlds: readonly World[],
  probs: Float64Array,
  topK = 8
): BeliefSummary {
  const z = () => new Float64Array(NUM_GEISHAS);
  if (worlds.length === 0) {
    return {
      nWorlds: 0,
      entropy: 0,
      handMarginals: z(),
      secretMarginals: z(),
      discardMarginals: z(),
      topHands: [],
    };
  }

  let total = 0;
  for (let i = 0; i < probs.length; i++) total += probs[i];
  const denom = total > 1e-30 ? total : 1e-30;

  let entropy = 0;
  const handMarginals = z();
  const secretMarginals = z();
  const discardMarginals = z();
  const handDist = new Map<string, number>();

  for (let i = 0; i < worlds.length; i++) {
    const p = probs[i] / denom;
    const clamped = p < 1e-30 ? 1e-30 : p > 1 ? 1 : p;
    entropy -= p * Math.log(clamped);
    const w = worlds[i];
    for (let g = 0; g < NUM_GEISHAS; g++) {
      handMarginals[g] += p * w.oppHand[g];
      secretMarginals[g] += p * w.oppSecret[g];
      discardMarginals[g] += p * w.oppDiscards[g];
    }
    const hs = countsToStr(w.oppHand);
    handDist.set(hs, (handDist.get(hs) ?? 0) + p);
  }

  const topHands = Array.from(handDist.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK);

  return {
    nWorlds: worlds.length,
    entropy,
    handMarginals,
    secretMarginals,
    discardMarginals,
    topHands,
  };
}
