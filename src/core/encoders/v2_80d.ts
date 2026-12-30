import { CARD_TO_IDX, CARDS, DECK_POINT, NUM_GEISHAS } from "../constants";
import type { HanamikojiState } from "../engine";

export const MAX_SEQ_LEN = 17;
export const OBS_DIM = 80;
export const OBS_VERSION = "v2_80d";

/**
 * Fill the 80-d player-observable tensor matching `hanamikoji/obs.py:fill_obs_80`.
 *
 * Per-geisha (7 x 10 = 70 dims):
 *   +0 own hand count, +1 own influence, +2 opp influence, +3 own secret,
 *   +4 own discard count, +5 gift_choices, +6 comp-L, +7 comp-R,
 *   +8 relative favor + 1.0, +9 DECK_POINT[g]
 * Global (10 dims):
 *   70..73 P0 tokens_used, 74..77 P1 tokens_used, 78 player === 0, 79 reserved (0)
 */
export function fillObs80(
  state: HanamikojiState,
  player: number,
  out: Float32Array = new Float32Array(OBS_DIM)
): Float32Array {
  out.fill(0);
  const opp = 1 - player;
  const hand = state.hands[player];
  const infSelf = state.influences[player];
  const infOpp = state.influences[opp];
  const secret = state.secrets[player];
  const discards = state.discards[player];
  const gift = state.giftChoices;
  const comp = state.competitionChoices;

  for (let i = 0; i < hand.length; i++) {
    out[CARD_TO_IDX[hand[i]] * 10] += 1;
  }
  if (secret !== null) {
    out[CARD_TO_IDX[secret] * 10 + 3] = 1;
  }
  if (discards !== null) {
    for (let i = 0; i < discards.length; i++) {
      out[CARD_TO_IDX[discards[i]] * 10 + 4] += 1;
    }
  }
  if (gift !== null) {
    for (let i = 0; i < gift.length; i++) {
      out[CARD_TO_IDX[gift[i]] * 10 + 5] += 1;
    }
  }
  if (comp !== null) {
    const left = comp[0];
    const right = comp[1];
    for (let i = 0; i < left.length; i++) out[CARD_TO_IDX[left[i]] * 10 + 6] += 1;
    for (let i = 0; i < right.length; i++) out[CARD_TO_IDX[right[i]] * 10 + 7] += 1;
  }

  for (let i = 0; i < NUM_GEISHAS; i++) {
    const offset = i * 10;
    out[offset + 1] = infSelf[i];
    out[offset + 2] = infOpp[i];
    const fav = player === 1 ? -state.favor[i] : state.favor[i];
    out[offset + 8] = fav + 1;
    out[offset + 9] = DECK_POINT[CARDS[i]];
  }

  const t0 = state.tokensUsed[0];
  const t1 = state.tokensUsed[1];
  for (let tok = 0; tok < 4; tok++) {
    out[70 + tok] = t0[tok] ? 1 : 0;
    out[74 + tok] = t1[tok] ? 1 : 0;
  }
  out[78] = player === 0 ? 1 : 0;
  return out;
}
