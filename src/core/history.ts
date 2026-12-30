import {
  ActionType,
  CARD_TO_IDX,
  CARDS,
  type Card,
  decodeAction,
  NUM_GEISHAS,
} from "./constants";
import { type HanamikojiState, makeReplayState } from "./engine";

export const TRACE_VERSION = "v2_20d";
export const STEP_DIM = 20;
export const DEAL_DRAW_AT_IDX = 4;

type AtKey =
  | "deal"
  | "draw"
  | ActionType.SECRET
  | ActionType.DISCARD
  | ActionType.GIFT
  | ActionType.COMPETITION;

const AT_IDX: Record<AtKey, number> = {
  [ActionType.SECRET]: 0,
  [ActionType.DISCARD]: 1,
  [ActionType.GIFT]: 2,
  [ActionType.COMPETITION]: 3,
  deal: 4,
  draw: 4,
};

export type TraceEvent =
  | { kind: "deal"; cardsP0: string[]; cardsP1: string[] }
  | { kind: "draw"; player: number; card: string }
  | { kind: "secret"; player: number; card: string }
  | { kind: "discard"; player: number; cards: string[] }
  | { kind: "gift"; proposer: number; offered: string[]; responderChoice: string }
  | {
      kind: "competition";
      proposer: number;
      left: string[];
      right: string[];
      responderChoice: string;
    };

function addCardsToSlice(out: Float32Array, offset: number, cards: readonly string[]): void {
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    if (c in CARD_TO_IDX) {
      out[offset + CARD_TO_IDX[c as Card]] += 1;
    }
  }
}

function writeStep(
  out: Float32Array,
  rowOffset: number,
  atKey: AtKey,
  isPov: boolean,
  cardsPov: readonly string[],
  cardsOpp: readonly string[]
): void {
  out[rowOffset + AT_IDX[atKey]] = 1;
  out[rowOffset + 5] = isPov ? 1 : 0;
  addCardsToSlice(out, rowOffset + 6, cardsPov);
  addCardsToSlice(out, rowOffset + 13, cardsOpp);
}

function writeEvent(ev: TraceEvent, pov: number, out: Float32Array, rowOffset: number): void {
  switch (ev.kind) {
    case "deal":
      writeStep(
        out,
        rowOffset,
        "deal",
        true,
        pov === 0 ? ev.cardsP0 : ev.cardsP1,
        pov === 0 ? ev.cardsP1 : ev.cardsP0
      );
      return;
    case "draw":
      if (ev.player === pov) {
        writeStep(out, rowOffset, "draw", true, ev.card ? [ev.card] : [], []);
      } else {
        writeStep(out, rowOffset, "draw", false, [], ev.card ? [ev.card] : []);
      }
      return;
    case "secret": {
      const isPov = ev.player === pov;
      writeStep(
        out,
        rowOffset,
        ActionType.SECRET,
        isPov,
        isPov && ev.card ? [ev.card] : [],
        []
      );
      return;
    }
    case "discard": {
      const isPov = ev.player === pov;
      writeStep(out, rowOffset, ActionType.DISCARD, isPov, isPov ? ev.cards : [], []);
      return;
    }
    case "gift": {
      const isPov = ev.proposer === pov;
      const choice = ev.responderChoice;
      const offered = ev.offered;
      const idx =
        choice === "L" ? 0 : choice === "M" ? 1 : choice === "R" ? 2 : offered.indexOf(choice);
      if (idx < 0 || idx >= offered.length) {
        throw new Error(`Invalid gift responderChoice "${choice}" for offered [${offered.join(",")}]`);
      }
      const chosen = [offered[idx]];
      const remain = [...offered.slice(0, idx), ...offered.slice(idx + 1)];
      writeStep(
        out,
        rowOffset,
        ActionType.GIFT,
        isPov,
        isPov ? remain : chosen,
        isPov ? chosen : remain
      );
      return;
    }
    case "competition": {
      const isPov = ev.proposer === pov;
      const chosen = ev.responderChoice === "L" ? ev.left : ev.right;
      const remain = ev.responderChoice === "L" ? ev.right : ev.left;
      writeStep(
        out,
        rowOffset,
        ActionType.COMPETITION,
        isPov,
        isPov ? remain : chosen,
        isPov ? chosen : remain
      );
      return;
    }
  }
}

/**
 * Zero out opponent card identity columns (13..19) on deal/draw rows so a fair
 * player cannot observe opponent initial hands or face-down draws.
 */
export function sanitizeTrace(trace: Float32Array, seqLen?: number): Float32Array {
  const out = Float32Array.from(trace);
  const rows = seqLen ?? Math.floor(out.length / STEP_DIM);
  for (let r = 0; r < rows; r++) {
    const base = r * STEP_DIM;
    let bestIdx = 0;
    let bestVal = out[base];
    for (let k = 1; k < 5; k++) {
      if (out[base + k] > bestVal) {
        bestVal = out[base + k];
        bestIdx = k;
      }
    }
    if (bestIdx === DEAL_DRAW_AT_IDX) {
      for (let c = 13; c < 13 + NUM_GEISHAS; c++) {
        out[base + c] = 0;
      }
    }
  }
  return out;
}

export class TraceTracker {
  events: TraceEvent[] = [];

  recordDeal(cardsP0: readonly string[], cardsP1: readonly string[]): void {
    this.events.push({ kind: "deal", cardsP0: [...cardsP0], cardsP1: [...cardsP1] });
  }

  recordDraw(player: number, card: string): void {
    this.events.push({ kind: "draw", player, card });
  }

  recordSecret(player: number, card: string): void {
    this.events.push({ kind: "secret", player, card });
  }

  recordDiscard(player: number, cards: readonly string[]): void {
    this.events.push({ kind: "discard", player, cards: [...cards] });
  }

  recordGift(proposer: number, offered: readonly string[], responderChoice: string): void {
    this.events.push({ kind: "gift", proposer, offered: [...offered], responderChoice });
  }

  recordCompetition(
    proposer: number,
    left: readonly string[],
    right: readonly string[],
    responderChoice: string
  ): void {
    this.events.push({
      kind: "competition",
      proposer,
      left: [...left],
      right: [...right],
      responderChoice,
    });
  }

  reset(): void {
    this.events.length = 0;
  }

  get length(): number {
    return this.events.length;
  }

  clone(): TraceTracker {
    const copy = new TraceTracker();
    for (const ev of this.events) {
      switch (ev.kind) {
        case "deal":
          copy.events.push({ kind: "deal", cardsP0: [...ev.cardsP0], cardsP1: [...ev.cardsP1] });
          break;
        case "draw":
          copy.events.push({ kind: "draw", player: ev.player, card: ev.card });
          break;
        case "secret":
          copy.events.push({ kind: "secret", player: ev.player, card: ev.card });
          break;
        case "discard":
          copy.events.push({ kind: "discard", player: ev.player, cards: [...ev.cards] });
          break;
        case "gift":
          copy.events.push({
            kind: "gift",
            proposer: ev.proposer,
            offered: [...ev.offered],
            responderChoice: ev.responderChoice,
          });
          break;
        case "competition":
          copy.events.push({
            kind: "competition",
            proposer: ev.proposer,
            left: [...ev.left],
            right: [...ev.right],
            responderChoice: ev.responderChoice,
          });
          break;
      }
    }
    return copy;
  }

  /**
   * Build flat row-major `(seqLen, 20)` trace tensor from `pov`'s perspective.
   * When `out` is provided, writes into the leading `events.length * 20` floats
   * (zeroing up to `out.length` when `clearTail` is true).
   */
  toTrace(pov: number, out?: Float32Array): Float32Array {
    const n = this.events.length;
    const needed = n * STEP_DIM;
    const buf = out ?? new Float32Array(needed);
    if (out) {
      out.fill(0);
    }
    for (let i = 0; i < n; i++) {
      writeEvent(this.events[i], pov, buf, i * STEP_DIM);
    }
    return buf;
  }
}

/**
 * Clone `tracker` with all opponent private card identities erased.
 * Preserves event timing, `pov`'s private cards, and public GIFT/COMPETITION offers.
 */
export function redactOppPrivateTracker(tracker: TraceTracker, pov: number): TraceTracker {
  const redacted = new TraceTracker();
  for (const ev of tracker.events) {
    switch (ev.kind) {
      case "deal":
        redacted.events.push(
          pov === 0
            ? { kind: "deal", cardsP0: [...ev.cardsP0], cardsP1: [] }
            : { kind: "deal", cardsP0: [], cardsP1: [...ev.cardsP1] }
        );
        break;
      case "draw":
        redacted.events.push({
          kind: "draw",
          player: ev.player,
          card: ev.player === pov ? ev.card : "",
        });
        break;
      case "secret":
        redacted.events.push({
          kind: "secret",
          player: ev.player,
          card: ev.player === pov ? ev.card : "",
        });
        break;
      case "discard":
        redacted.events.push({
          kind: "discard",
          player: ev.player,
          cards: ev.player === pov ? [...ev.cards] : [],
        });
        break;
      case "gift":
        redacted.events.push({
          kind: "gift",
          proposer: ev.proposer,
          offered: [...ev.offered],
          responderChoice: ev.responderChoice,
        });
        break;
      case "competition":
        redacted.events.push({
          kind: "competition",
          proposer: ev.proposer,
          left: [...ev.left],
          right: [...ev.right],
          responderChoice: ev.responderChoice,
        });
        break;
    }
  }
  return redacted;
}

export type PendingGift = [proposer: number, offered: string[]] | null;
export type PendingComp = [proposer: number, left: string[], right: string[]] | null;

export interface TrackerStepState {
  dealingWasActive: boolean;
  pendingGift: PendingGift;
  pendingComp: PendingComp;
}

export function stepTrackerChance(
  state: HanamikojiState,
  action: number,
  tracker: TraceTracker,
  dealingWasActive: boolean,
  pendingGift: PendingGift,
  pendingComp: PendingComp
): TrackerStepState {
  const card = CARDS[action];
  const pre0 = state.hands[0].length;
  const pre1 = state.hands[1].length;
  state.applyAction(action);
  const post0 = state.hands[0].length;
  const post1 = state.hands[1].length;
  const drew = post0 > pre0 ? 0 : post1 > pre1 ? 1 : -1;
  const dealingNow = !state.dealingDone;

  if (dealingWasActive && !dealingNow) {
    tracker.reset();
    tracker.recordDeal(state.hands[0], state.hands[1]);
    pendingGift = null;
    pendingComp = null;
  } else if (!dealingNow && drew >= 0) {
    tracker.recordDraw(drew, card);
  }
  return { dealingWasActive: dealingNow, pendingGift, pendingComp };
}

export function stepTrackerPlayer(
  state: HanamikojiState,
  actor: number,
  action: number,
  tracker: TraceTracker,
  pendingGift: PendingGift,
  pendingComp: PendingComp
): TrackerStepState {
  const { actionType, choices } = decodeAction(action);
  if (actionType === ActionType.SECRET) {
    tracker.recordSecret(actor, choices[0]);
  } else if (actionType === ActionType.DISCARD) {
    tracker.recordDiscard(actor, choices);
  } else if (actionType === ActionType.GIFT) {
    pendingGift = [actor, [...choices]];
  } else if (actionType === ActionType.RESPOND_GIFT && pendingGift !== null) {
    tracker.recordGift(pendingGift[0], pendingGift[1], choices[0]);
    pendingGift = null;
  } else if (actionType === ActionType.COMPETITION) {
    pendingComp = [actor, choices.slice(0, 2), choices.slice(2, 4)];
  } else if (actionType === ActionType.RESPOND_COMPETITION && pendingComp !== null) {
    tracker.recordCompetition(pendingComp[0], pendingComp[1], pendingComp[2], choices[0]);
    pendingComp = null;
  }
  state.applyAction(action);
  return { dealingWasActive: !state.dealingDone, pendingGift, pendingComp };
}

export function reconstructTracker(state: HanamikojiState): TraceTracker {
  const tracker = new TraceTracker();
  const replay = makeReplayState(state);
  let step: TrackerStepState = {
    dealingWasActive: true,
    pendingGift: null,
    pendingComp: null,
  };
  for (const action of state.history()) {
    if (replay.isTerminal()) break;
    if (replay.isChanceNode()) {
      step = stepTrackerChance(
        replay,
        action,
        tracker,
        step.dealingWasActive,
        step.pendingGift,
        step.pendingComp
      );
    } else {
      const actor = replay.currentPlayer();
      step = stepTrackerPlayer(
        replay,
        actor,
        action,
        tracker,
        step.pendingGift,
        step.pendingComp
      );
    }
  }
  return tracker;
}
