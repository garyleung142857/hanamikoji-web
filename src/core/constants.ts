import actionMapJson from "../../public/models/action_maps/v2_508.json";

export const CARDS = ["A", "B", "C", "D", "E", "F", "G"] as const;
export type Card = (typeof CARDS)[number];

export const NUM_GEISHAS = 7;

export const DECK_POINT: Record<Card, number> = {
  A: 2,
  B: 2,
  C: 2,
  D: 3,
  E: 3,
  F: 4,
  G: 5,
};

export const DECK_COUNTS_INIT: readonly number[] = [2, 2, 2, 3, 3, 4, 5];

export const CARD_TO_IDX: Record<Card, number> = {
  A: 0,
  B: 1,
  C: 2,
  D: 3,
  E: 4,
  F: 5,
  G: 6,
};

export const TOTAL_POINTS = 21;

export const PLAYER_CHANCE = -1;
export const PLAYER_TERMINAL = -4;

export enum ActionType {
  SECRET = 1,
  DISCARD = 2,
  GIFT = 3,
  COMPETITION = 4,
  RESPOND_GIFT = 5,
  RESPOND_COMPETITION = 6,
}

export const TOKENS_CORRESPONDING_ACTIONS: readonly ActionType[] = [
  ActionType.SECRET,
  ActionType.DISCARD,
  ActionType.GIFT,
  ActionType.COMPETITION,
];

// Read-only exported artifact from hanamikoji-ataraxos (never hand-regenerate).
export const ACTION_MAP_ID = actionMapJson.id;
export const ACTION_MAP: readonly string[] = actionMapJson.actions;

if (ACTION_MAP.length !== actionMapJson.num_actions) {
  throw new Error(
    `Action map "${ACTION_MAP_ID}" length mismatch: ${ACTION_MAP.length} vs ${actionMapJson.num_actions}`
  );
}

const ACTION_INDEX = new Map<string, number>();
for (let i = 0; i < ACTION_MAP.length; i++) {
  ACTION_INDEX.set(ACTION_MAP[i], i);
}

export const GIFT_IDS: readonly number[] = ACTION_MAP.reduce<number[]>((acc, s, i) => {
  if (s.startsWith(String(ActionType.RESPOND_GIFT))) acc.push(i);
  return acc;
}, []);
export const GIFT_ID_SET: ReadonlySet<number> = new Set(GIFT_IDS);

export const COMPETITION_IDS: readonly number[] = ACTION_MAP.reduce<number[]>((acc, s, i) => {
  if (s.startsWith(String(ActionType.RESPOND_COMPETITION))) acc.push(i);
  return acc;
}, []);
export const COMPETITION_ID_SET: ReadonlySet<number> = new Set(COMPETITION_IDS);

export function emptyDeckCounts(): number[] {
  return [...DECK_COUNTS_INIT];
}

export function encodeAction(actionType: ActionType, choices: readonly string[]): number {
  const key = `${actionType}${choices.join("")}`;
  const id = ACTION_INDEX.get(key);
  if (id === undefined) {
    throw new Error(`Unknown action encoding: "${key}"`);
  }
  return id;
}

export interface DecodedAction {
  actionType: ActionType;
  choices: string[];
}

export function decodeAction(actionId: number): DecodedAction {
  const s = ACTION_MAP[actionId];
  if (s === undefined) {
    throw new Error(`Invalid action ID: ${actionId}`);
  }
  const actionType = Number(s[0]) as ActionType;
  const choices = s.slice(1).split("");
  return { actionType, choices };
}

function pairKey(a: string, b: string, c: string, d: string): string {
  const p1 = a + b;
  const p2 = c + d;
  return p1 <= p2 ? p1 + p2 : p2 + p1;
}

/** Return canonical 2+2 pair partition strings for every 4-card subset of `cards`. */
export function competitionSplits(cards: readonly string[]): Set<string> {
  const splits = new Set<string>();
  const n = cards.length;
  for (let i = 0; i < n - 3; i++) {
    const c1 = cards[i];
    for (let j = i + 1; j < n - 2; j++) {
      const c2 = cards[j];
      for (let k = j + 1; k < n - 1; k++) {
        const c3 = cards[k];
        for (let l = k + 1; l < n; l++) {
          const c4 = cards[l];
          splits.add(pairKey(c1, c2, c3, c4));
          splits.add(pairKey(c1, c3, c2, c4));
          splits.add(pairKey(c1, c4, c2, c3));
        }
      }
    }
  }
  return splits;
}

export function legalActionIdsByActionType(actionType: ActionType, hand: readonly string[]): number[] {
  const sorted = [...hand].sort();
  if (actionType === ActionType.SECRET) {
    const seen = new Set<string>();
    const out: number[] = [];
    for (const c of sorted) {
      if (!seen.has(c)) {
        seen.add(c);
        out.push(encodeAction(actionType, [c]));
      }
    }
    return out;
  }
  if (actionType === ActionType.DISCARD) {
    const seen = new Set<string>();
    const out: number[] = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const key = sorted[i] + sorted[j];
        if (!seen.has(key)) {
          seen.add(key);
          out.push(encodeAction(actionType, [sorted[i], sorted[j]]));
        }
      }
    }
    return out;
  }
  if (actionType === ActionType.GIFT) {
    const seen = new Set<string>();
    const out: number[] = [];
    for (let i = 0; i < sorted.length - 2; i++) {
      for (let j = i + 1; j < sorted.length - 1; j++) {
        for (let k = j + 1; k < sorted.length; k++) {
          const key = sorted[i] + sorted[j] + sorted[k];
          if (!seen.has(key)) {
            seen.add(key);
            out.push(encodeAction(actionType, [sorted[i], sorted[j], sorted[k]]));
          }
        }
      }
    }
    return out;
  }
  if (actionType === ActionType.COMPETITION) {
    const out: number[] = [];
    for (const s of competitionSplits(sorted)) {
      out.push(encodeAction(actionType, [s]));
    }
    return out;
  }
  if (actionType === ActionType.RESPOND_GIFT) {
    return [...GIFT_IDS];
  }
  if (actionType === ActionType.RESPOND_COMPETITION) {
    return [...COMPETITION_IDS];
  }
  return [];
}

/** Legal RESPOND_GIFT IDs: one ID per distinct offered face, ordered A..G. */
export function respondGiftIds(choices: readonly string[]): number[] {
  const distinct = [...new Set(choices)].sort(
    (a, b) => CARD_TO_IDX[a as Card] - CARD_TO_IDX[b as Card]
  );
  return distinct.map((f) => encodeAction(ActionType.RESPOND_GIFT, [f]));
}

export function isCard(s: string): s is Card {
  return s in CARD_TO_IDX;
}
