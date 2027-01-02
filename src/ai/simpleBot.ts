import {
  ActionType,
  CARD_TO_IDX,
  CARDS,
  type Card,
  DECK_POINT,
  decodeAction,
  NUM_GEISHAS,
} from "../core/constants";
import type { POVState } from "./povState";

export type SimpleBotMode = "random" | "heuristic";

function countCards(cards: readonly Card[]): Int32Array {
  const counts = new Int32Array(NUM_GEISHAS);
  for (let i = 0; i < cards.length; i++) {
    counts[CARD_TO_IDX[cards[i]]] += 1;
  }
  return counts;
}

/**
 * Naive per-lane marginal value using ONLY POV-observable information.
 * Intentionally ignores opponent hand deduction, 4-item count, 11-pt win
 * threshold, and favor tiebreak carryover so this bot plays sensibly yet remains beatable.
 */
function computeLaneValues(povState: POVState): Float64Array {
  const pov = povState.pov;
  const opp = 1 - pov;
  const discardCounts = countCards(povState.povDiscards);
  const secretIdx = povState.povSecret !== null ? CARD_TO_IDX[povState.povSecret] : -1;
  const values = new Float64Array(NUM_GEISHAS);

  for (let i = 0; i < NUM_GEISHAS; i++) {
    const p = DECK_POINT[CARDS[i]];
    const infPov = povState.influences[pov][i];
    const infOpp = povState.influences[opp][i];
    const own = infPov + (secretIdx === i ? 1 : 0);
    const diff = own - infOpp;
    const unknown = p - infPov - infOpp - discardCounts[i];

    if (diff > unknown || -diff > unknown) {
      values[i] = 0.1;
    } else if (diff === 0) {
      values[i] = p * 1.15;
    } else if (Math.abs(diff) === 1) {
      values[i] = p * 1.0;
    } else {
      values[i] = p * 0.5;
    }
  }
  return values;
}

function scoreAction(actionId: number, laneValues: Float64Array): number {
  const { actionType, choices } = decodeAction(actionId);
  const val = (c: string) => laneValues[CARD_TO_IDX[c as Card]];

  switch (actionType) {
    case ActionType.SECRET:
      return val(choices[0]);
    case ActionType.DISCARD:
      return -(val(choices[0]) + val(choices[1]));
    case ActionType.GIFT: {
      const v0 = val(choices[0]);
      const v1 = val(choices[1]);
      const v2 = val(choices[2]);
      const maxV = Math.max(v0, v1, v2);
      return v0 + v1 + v2 - 2 * maxV;
    }
    case ActionType.COMPETITION: {
      const leftV = val(choices[0]) + val(choices[1]);
      const rightV = val(choices[2]) + val(choices[3]);
      return Math.min(leftV, rightV);
    }
    case ActionType.RESPOND_GIFT:
      return val(choices[0]);
    case ActionType.RESPOND_COMPETITION:
      // Evaluated using the caller's actual competitionChoices in pickSimpleBotAction.
      return 0;
  }
}

/**
 * Pure-TypeScript bot operating strictly on `POVState` (no hidden opponent info,
 * no deck order, no ONNX model required).
 */
export function pickSimpleBotAction(
  povState: POVState,
  mode: SimpleBotMode,
  rng: () => number = Math.random
): number {
  const templateState = povState.toTemplateState();
  const legal = templateState.legalActions(povState.pov);
  if (legal.length === 1) return legal[0];

  if (mode === "random") {
    // Response turns have only one action type; normal turns pick token type
    // uniformly first so high-cardinality COMPETITION splits don't dominate.
    if (povState.giftChoices !== null || povState.competitionChoices !== null) {
      return legal[Math.floor(rng() * legal.length)];
    }
    const byType = new Map<ActionType, number[]>();
    for (const a of legal) {
      const { actionType } = decodeAction(a);
      let bucket = byType.get(actionType);
      if (!bucket) {
        bucket = [];
        byType.set(actionType, bucket);
      }
      bucket.push(a);
    }
    const types = Array.from(byType.keys());
    const chosenType = types[Math.floor(rng() * types.length)];
    const candidates = byType.get(chosenType)!;
    return candidates[Math.floor(rng() * candidates.length)];
  }

  const laneValues = computeLaneValues(povState);
  const val = (c: Card) => laneValues[CARD_TO_IDX[c]];

  // Response turns: pick highest marginal card / pile (+ small jitter).
  if (povState.giftChoices !== null) {
    let bestA = legal[0];
    let bestScore = -1e9;
    for (const a of legal) {
      const s = scoreAction(a, laneValues) + rng() * 0.6;
      if (s > bestScore) {
        bestScore = s;
        bestA = a;
      }
    }
    return bestA;
  }

  if (povState.competitionChoices !== null) {
    const [left, right] = povState.competitionChoices;
    const leftVal = left.reduce((acc, c) => acc + val(c), 0);
    const rightVal = right.reduce((acc, c) => acc + val(c), 0);
    let bestA = legal[0];
    let bestScore = -1e9;
    for (const a of legal) {
      const { choices } = decodeAction(a);
      const s = (choices[0] === "L" ? leftVal : rightVal) + rng() * 0.6;
      if (s > bestScore) {
        bestScore = s;
        bestA = a;
      }
    }
    return bestA;
  }

  // Normal turns: pick an available action type uniformly to avoid robotic ordering,
  // then pick the best-scoring move within that token (+ small jitter).
  const byType = new Map<ActionType, number[]>();
  for (const a of legal) {
    const { actionType } = decodeAction(a);
    let bucket = byType.get(actionType);
    if (!bucket) {
      bucket = [];
      byType.set(actionType, bucket);
    }
    bucket.push(a);
  }
  const types = Array.from(byType.keys());
  const chosenType = types[Math.floor(rng() * types.length)];
  const candidates = byType.get(chosenType)!;

  let bestA = candidates[0];
  let bestScore = -1e9;
  for (const a of candidates) {
    const s = scoreAction(a, laneValues) + rng() * 0.6;
    if (s > bestScore) {
      bestScore = s;
      bestA = a;
    }
  }
  return bestA;
}
