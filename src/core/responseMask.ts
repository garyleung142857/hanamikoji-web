import {
  CARD_TO_IDX,
  CARDS,
  type Card,
  COMPETITION_ID_SET,
  DECK_POINT,
  decodeAction,
  GIFT_ID_SET,
  NUM_GEISHAS,
} from "./constants";
import type { HanamikojiState } from "./engine";

const T_SECRET = 0;
const T_DISCARD = 1;
const T_GIFT = 2;
const T_COMPETITION = 3;

interface ResponseOption {
  actionId: number;
  take: Card[];
  give: Card[];
}

type FaceKey = [ordinal: number, marginTiebreak: number];

function getOptions(state: HanamikojiState, legalActionIds: readonly number[]): ResponseOption[] {
  if (state.giftChoices !== null) {
    const opts: ResponseOption[] = [];
    for (const aid of legalActionIds) {
      if (!GIFT_ID_SET.has(aid)) continue;
      const { choices } = decodeAction(aid);
      const face = choices[0] as Card;
      const idx = state.giftChoices.indexOf(face);
      if (idx === -1) continue;
      opts.push({
        actionId: aid,
        take: [state.giftChoices[idx]],
        give: [...state.giftChoices.slice(0, idx), ...state.giftChoices.slice(idx + 1)],
      });
    }
    return opts;
  }
  if (state.competitionChoices !== null) {
    const opts: ResponseOption[] = [];
    for (const aid of legalActionIds) {
      if (!COMPETITION_ID_SET.has(aid)) continue;
      const { choices } = decodeAction(aid);
      const i = choices[0] === "L" ? 0 : 1;
      opts.push({
        actionId: aid,
        take: [...state.competitionChoices[i]],
        give: [...state.competitionChoices[1 - i]],
      });
    }
    return opts;
  }
  return [];
}

function fixedTotals(state: HanamikojiState, pov: number, includePrivate: boolean) {
  const opp = 1 - pov;
  const res = state.influences[pov].slice();
  const oppInf = state.influences[opp].slice();
  const locRes = res.slice();
  const locOpp = oppInf.slice();

  if (includePrivate) {
    const discards = state.discards[pov];
    if (discards !== null) {
      for (const c of discards) locRes[CARD_TO_IDX[c]] += 1;
    }
    const secret = state.secrets[pov];
    if (secret !== null) {
      const idx = CARD_TO_IDX[secret];
      res[idx] += 1;
      locRes[idx] += 1;
    }
  }
  return { res, oppInf, locRes, locOpp };
}

function countFace(cards: readonly Card[]): number[] {
  const cnt = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < cards.length; i++) cnt[CARD_TO_IDX[cards[i]]] += 1;
  return cnt;
}

function faceStatus(
  state: HanamikojiState,
  pov: number,
  includePrivate: boolean,
  taken: readonly Card[],
  give: readonly Card[]
): FaceKey[] {
  const { res, oppInf, locRes, locOpp } = fixedTotals(state, pov, includePrivate);
  const tk = countFace(taken);
  const gv = countFace(give);
  const out: FaceKey[] = new Array(NUM_GEISHAS);

  for (let fi = 0; fi < NUM_GEISHAS; fi++) {
    const face = CARDS[fi];
    const m = res[fi] + tk[fi] - (oppInf[fi] + gv[fi]);
    const h = Math.max(DECK_POINT[face] - (locRes[fi] + tk[fi]) - (locOpp[fi] + gv[fi]), 0);
    const fa = state.favor[fi];
    const favorsPov = (fa === -1 && pov === 0) || (fa === 1 && pov === 1);

    let s: number;
    if (m - h > 0) s = 4;
    else if (m + h < 0) s = 0;
    else if (m === 0 && favorsPov) s = 3;
    else if (m === 0 && fa !== 0) s = 1;
    else if (m === 0) s = 2;
    else if (m > 0) s = 3;
    else s = 1;

    out[fi] = [s, s === 1 || s === 2 || s === 3 ? m : 0];
  }
  return out;
}

function dominates(a: readonly FaceKey[], b: readonly FaceKey[]): boolean {
  let strict = false;
  for (let fi = 0; fi < NUM_GEISHAS; fi++) {
    const [as, am] = a[fi];
    const [bs, bm] = b[fi];
    if (as < bs || (as === bs && am < bm)) return false;
    if (as > bs || (as === bs && am > bm)) strict = true;
  }
  return strict;
}

function dominatedIds(
  state: HanamikojiState,
  pov: number,
  legalActionIds: readonly number[],
  includePrivate: boolean,
  includeGive = true
): number[] {
  const opts = getOptions(state, legalActionIds);
  if (opts.length < 2) return [];
  const statuses = opts.map((o) =>
    faceStatus(state, pov, includePrivate, o.take, includeGive ? o.give : [])
  );
  const dominated: number[] = [];
  for (let i = 0; i < opts.length; i++) {
    for (let j = 0; j < opts.length; j++) {
      if (j !== i && dominates(statuses[j], statuses[i])) {
        dominated.push(opts[i].actionId);
        break;
      }
    }
  }
  return dominated;
}

export function channelLive(state: HanamikojiState, pov: number): boolean {
  const oppTokens = state.tokensUsed[1 - pov];
  const oppFree: number[] = [];
  for (let i = 0; i < 4; i++) {
    if (!oppTokens[i]) oppFree.push(i);
  }
  if (oppFree.length === 0) return false;
  if (oppFree.length === 1 && (oppFree[0] === T_SECRET || oppFree[0] === T_DISCARD)) {
    const povTokens = state.tokensUsed[pov];
    return !povTokens[T_GIFT] || !povTokens[T_COMPETITION];
  }
  return true;
}

export function dominatedResponseReport(state: HanamikojiState): {
  publicIds: number[];
  privateOnlyIds: number[];
  channelLive: boolean;
} {
  const pov = state.currentPlayer();
  const legal = state.legalActions(pov);
  const respondSet = state.giftChoices !== null ? GIFT_ID_SET : COMPETITION_ID_SET;
  if (!legal.some((a) => respondSet.has(a))) {
    return { publicIds: [], privateOnlyIds: [], channelLive: true };
  }
  const publicIds = dominatedIds(state, pov, legal, false);
  const privateIds = dominatedIds(state, pov, legal, true);
  const publicSet = new Set(publicIds);
  const privateOnlyIds = privateIds.filter((a) => !publicSet.has(a));
  return { publicIds, privateOnlyIds, channelLive: channelLive(state, pov) };
}

export function maskedResponseIds(state: HanamikojiState): number[] {
  const pov = state.currentPlayer();
  const legal = state.legalActions(pov);
  const respondSet = state.giftChoices !== null ? GIFT_ID_SET : COMPETITION_ID_SET;
  if (!legal.some((a) => respondSet.has(a))) return [];
  if (channelLive(state, pov)) return [];
  return dominatedIds(state, pov, legal, true);
}

export function deadTakeFaces(state: HanamikojiState, pov: number): Card[] {
  const status = faceStatus(state, pov, true, [], []);
  const out: Card[] = [];
  for (let fi = 0; fi < NUM_GEISHAS; fi++) {
    const s = status[fi][0];
    if (s === 0 || s === 4) out.push(CARDS[fi]);
  }
  return out;
}
