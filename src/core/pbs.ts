import { CARD_TO_IDX, CARDS, type Card, DECK_COUNTS_INIT, NUM_GEISHAS } from "./constants";
import type { HanamikojiState } from "./engine";

// Cards each token removes from a player's hand [SECRET, DISCARD, GIFT, COMPETITION].
export const TOKEN_CARDS: readonly [number, number, number, number] = [1, 2, 3, 4];

export interface World {
  oppHand: Int32Array; // length 7
  oppSecret: Int32Array; // length 7
  oppDiscards: Int32Array; // length 7
}

export interface OpponentHoldings {
  unknownPool: Int32Array; // length 7
  oppTotal: number;
  secretSize: number;
  discardSize: number;
}

const LOG_FACT_CACHE: number[] = [0];
function logFactorial(k: number): number {
  for (let i = LOG_FACT_CACHE.length; i <= k; i++) {
    LOG_FACT_CACHE.push(LOG_FACT_CACHE[i - 1] + Math.log(i));
  }
  return LOG_FACT_CACHE[k];
}

export function countsToCards(counts: ArrayLike<number>): Card[] {
  const out: Card[] = [];
  for (let gi = 0; gi < NUM_GEISHAS; gi++) {
    const n = counts[gi];
    for (let k = 0; k < n; k++) out.push(CARDS[gi]);
  }
  return out;
}

/**
 * Compute unknown card pool and opponent hidden-slot sizes from PUBLIC state
 * plus `pov`'s own private cards only (never reads opponent hand/secret/discards).
 */
export function opponentHoldings(state: HanamikojiState, pov: number): OpponentHoldings {
  const opp = 1 - pov;
  const knownPov = new Int32Array(NUM_GEISHAS);

  const povHand = state.hands[pov];
  for (let i = 0; i < povHand.length; i++) knownPov[CARD_TO_IDX[povHand[i]]] += 1;
  if (state.secrets[pov] !== null) knownPov[CARD_TO_IDX[state.secrets[pov]!]] += 1;
  const povDisc = state.discards[pov];
  if (povDisc !== null) {
    for (let i = 0; i < povDisc.length; i++) knownPov[CARD_TO_IDX[povDisc[i]]] += 1;
  }
  const povInf = state.influences[pov];
  for (let i = 0; i < NUM_GEISHAS; i++) knownPov[i] += povInf[i];

  const knownOpp = new Int32Array(NUM_GEISHAS);
  const oppInf = state.influences[opp];
  for (let i = 0; i < NUM_GEISHAS; i++) knownOpp[i] += oppInf[i];
  if (state.giftChoices !== null) {
    for (let i = 0; i < state.giftChoices.length; i++) {
      knownOpp[CARD_TO_IDX[state.giftChoices[i]]] += 1;
    }
  }
  if (state.competitionChoices !== null) {
    for (const pile of state.competitionChoices) {
      for (let i = 0; i < pile.length; i++) {
        knownOpp[CARD_TO_IDX[pile[i]]] += 1;
      }
    }
  }

  const unknownPool = new Int32Array(NUM_GEISHAS);
  for (let i = 0; i < NUM_GEISHAS; i++) {
    const rem = DECK_COUNTS_INIT[i] - knownPov[i] - knownOpp[i];
    unknownPool[i] = rem > 0 ? rem : 0;
  }

  const t = state.tokensUsed[opp];
  const secretSize = t[0] ? 1 : 0;
  const discardSize = t[1] ? 2 : 0;
  let oppHandSize = 0;
  for (let i = 0; i < 4; i++) {
    if (!t[i]) oppHandSize += TOKEN_CARDS[i] - 1;
  }

  return {
    unknownPool,
    oppTotal: oppHandSize + secretSize + discardSize,
    secretSize,
    discardSize,
  };
}

/**
 * Exact log-prior log P_deal(H, S, D) up to an additive constant:
 *   sum_{c=0..6} (ln(p!) - ln(h!) - ln(s!) - ln(d!) - ln((p-h-s-d)!))
 */
export function worldDealLogPrior(
  state: HanamikojiState,
  pov: number,
  worlds: readonly World[]
): Float64Array {
  const n = worlds.length;
  const out = new Float64Array(n);
  if (n === 0) return out;

  const { unknownPool } = opponentHoldings(state, pov);
  let maxP = 0;
  for (let c = 0; c < NUM_GEISHAS; c++) {
    if (unknownPool[c] > maxP) maxP = unknownPool[c];
  }
  logFactorial(maxP); // warm cache

  for (let i = 0; i < n; i++) {
    const w = worlds[i];
    let lw = 0;
    let valid = true;
    for (let c = 0; c < NUM_GEISHAS; c++) {
      const p = unknownPool[c];
      const h = w.oppHand[c];
      const s = w.oppSecret[c];
      const d = w.oppDiscards[c];
      const r = p - h - s - d;
      if (h < 0 || s < 0 || d < 0 || r < 0) {
        valid = false;
        break;
      }
      lw +=
        LOG_FACT_CACHE[p] -
        LOG_FACT_CACHE[h] -
        LOG_FACT_CACHE[s] -
        LOG_FACT_CACHE[d] -
        LOG_FACT_CACHE[r];
    }
    out[i] = valid ? lw : -1e30;
  }
  return out;
}

export function worldDealPrior(
  state: HanamikojiState,
  pov: number,
  worlds: readonly World[]
): Float64Array {
  const n = worlds.length;
  const out = new Float64Array(n);
  if (n === 0) return out;

  const logW = worldDealLogPrior(state, pov, worlds);
  let maxLw = -Infinity;
  for (let i = 0; i < n; i++) {
    if (logW[i] > maxLw) maxLw = logW[i];
  }
  if (maxLw <= -1e29) {
    out.fill(1 / n);
    return out;
  }
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.exp(logW[i] - maxLw);
    out[i] = v;
    sum += v;
  }
  for (let i = 0; i < n; i++) out[i] /= sum;
  return out;
}

export function enumerateWorldCount(
  state: HanamikojiState,
  pov: number,
  maxCount = 10_000_000
): number {
  const { unknownPool, oppTotal, secretSize, discardSize } = opponentHoldings(state, pov);
  const handSize = oppTotal - secretSize - discardSize;
  if (oppTotal < 0 || handSize < 0) return 0;

  let dp = new Map<number, number>([[0, 1]]);
  // Pack (xh, xs, xd) into a small integer key: max values are <= 21
  const pack = (h: number, s: number, d: number) => (h << 10) | (s << 5) | d;

  for (let gi = 0; gi < NUM_GEISHAS; gi++) {
    const p = unknownPool[gi];
    const ndp = new Map<number, number>();
    for (const [key, ways] of dp) {
      const xh = key >> 10;
      const xs = (key >> 5) & 31;
      const xd = key & 31;
      for (let a = 0; a <= p; a++) {
        if (xh + a > handSize) break;
        for (let b = 0; b <= p - a; b++) {
          if (xs + b > secretSize) break;
          for (let c = 0; c <= p - a - b; c++) {
            if (xd + c > discardSize) break;
            const nkey = pack(xh + a, xs + b, xd + c);
            ndp.set(nkey, (ndp.get(nkey) ?? 0) + ways);
          }
        }
      }
    }
    dp = ndp;
  }

  const count = dp.get(pack(handSize, secretSize, discardSize)) ?? 0;
  return count < maxCount ? count : maxCount;
}

export function enumerateWorlds(
  state: HanamikojiState,
  pov: number,
  maxWorlds = 200_000
): World[] {
  const { unknownPool, oppTotal, secretSize, discardSize } = opponentHoldings(state, pov);
  const handSize = oppTotal - secretSize - discardSize;
  if (oppTotal < 0 || handSize < 0) return [];

  const handVec = new Int32Array(NUM_GEISHAS);
  const secVec = new Int32Array(NUM_GEISHAS);
  const discVec = new Int32Array(NUM_GEISHAS);
  const out: World[] = [];

  const rec = (i: number, rh: number, rs: number, rd: number): void => {
    if (out.length >= maxWorlds) return;
    if (i === NUM_GEISHAS) {
      if (rh === 0 && rs === 0 && rd === 0) {
        out.push({
          oppHand: handVec.slice(),
          oppSecret: secVec.slice(),
          oppDiscards: discVec.slice(),
        });
      }
      return;
    }
    const p = unknownPool[i];
    const maxA = p < rh ? p : rh;
    for (let a = 0; a <= maxA; a++) {
      const maxB = p - a < rs ? p - a : rs;
      for (let b = 0; b <= maxB; b++) {
        const maxC = p - a - b < rd ? p - a - b : rd;
        for (let c = 0; c <= maxC; c++) {
          handVec[i] = a;
          secVec[i] = b;
          discVec[i] = c;
          rec(i + 1, rh - a, rs - b, rd - c);
          if (out.length >= maxWorlds) return;
        }
      }
    }
  };

  rec(0, handSize, secretSize, discardSize);
  return out;
}

export function sampleWorlds(
  state: HanamikojiState,
  pov: number,
  k = 1,
  rng: () => number = Math.random
): World[] {
  const { unknownPool, oppTotal, secretSize, discardSize } = opponentHoldings(state, pov);
  const handSize = oppTotal - secretSize - discardSize;
  if (oppTotal < 0 || handSize < 0) return [];

  const out: World[] = [];
  for (let s = 0; s < k; s++) {
    const remaining = unknownPool.slice();
    const drawn: number[] = [];
    let remTotal = 0;
    for (let i = 0; i < NUM_GEISHAS; i++) remTotal += remaining[i];

    for (let step = 0; step < oppTotal && remTotal > 0; step++) {
      let r = rng() * remTotal;
      let picked = 0;
      for (let i = 0; i < NUM_GEISHAS; i++) {
        r -= remaining[i];
        if (r < 0) {
          picked = i;
          break;
        }
        picked = i;
      }
      drawn.push(picked);
      remaining[picked] -= 1;
      remTotal -= 1;
    }

    // Fisher-Yates shuffle
    for (let i = drawn.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = drawn[i];
      drawn[i] = drawn[j];
      drawn[j] = tmp;
    }

    const oppHand = new Int32Array(NUM_GEISHAS);
    const oppSecret = new Int32Array(NUM_GEISHAS);
    const oppDiscards = new Int32Array(NUM_GEISHAS);
    for (let i = 0; i < drawn.length; i++) {
      const gi = drawn[i];
      if (i < handSize) oppHand[gi] += 1;
      else if (i < handSize + secretSize) oppSecret[gi] += 1;
      else oppDiscards[gi] += 1;
    }
    out.push({ oppHand, oppSecret, oppDiscards });
  }
  return out;
}

/**
 * Clone `state` and inject `world` as the opponent's hidden info, recomputing
 * `deckCounts` so all known/assigned cards are removed from the draw deck.
 */
export function determinize(state: HanamikojiState, pov: number, world: World): HanamikojiState {
  const s = state.clone();
  const opp = 1 - pov;

  s.hands[opp] = countsToCards(world.oppHand);
  const secretCards = countsToCards(world.oppSecret);
  const discardCards = countsToCards(world.oppDiscards);
  s.secrets[opp] = secretCards.length > 0 ? secretCards[0] : null;
  s.discards[opp] = discardCards.length > 0 ? discardCards : null;

  const known = new Int32Array(NUM_GEISHAS);
  for (const p of [0, 1] as const) {
    for (const c of s.hands[p]) known[CARD_TO_IDX[c]] += 1;
    if (s.secrets[p] !== null) known[CARD_TO_IDX[s.secrets[p]!]] += 1;
    const disc = s.discards[p];
    if (disc !== null) {
      for (const c of disc) known[CARD_TO_IDX[c]] += 1;
    }
    const inf = s.influences[p];
    for (let i = 0; i < NUM_GEISHAS; i++) known[i] += inf[i];
  }
  if (s.giftChoices !== null) {
    for (const c of s.giftChoices) known[CARD_TO_IDX[c]] += 1;
  }
  if (s.competitionChoices !== null) {
    for (const pile of s.competitionChoices) {
      for (const c of pile) known[CARD_TO_IDX[c]] += 1;
    }
  }

  for (let i = 0; i < NUM_GEISHAS; i++) {
    const rem = DECK_COUNTS_INIT[i] - known[i];
    s.deckCounts[i] = rem > 0 ? rem : 0;
  }
  return s;
}
