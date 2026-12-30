import {
  ActionType,
  CARD_TO_IDX,
  type Card,
  decodeAction,
  NUM_GEISHAS,
} from "../core/constants";
import { HanamikojiState } from "../core/engine";
import {
  type PendingComp,
  type PendingGift,
  redactOppPrivateTracker,
  sanitizeTrace,
  TraceTracker,
} from "../core/history";
import { buildOppSteps, makeRawOppStep, type OppStep, type RawOppStep } from "./beliefChain";

/**
 * Pure POV event sent from main thread to botWorker.
 * TypeScript enforces that opponent private cards (secret/discard/draw/hand)
 * and deck order can NEVER be passed across the worker boundary.
 */
export type PovEvent =
  | {
      kind: "round_start";
      roundNumber: number;
      startPlayerId: number;
      favor: readonly number[];
      botHand: readonly Card[];
    }
  | { kind: "pov_draw"; card: Card }
  | { kind: "opp_draw" }
  | { kind: "pov_action"; actionId: number }
  | { kind: "opp_secret" }
  | { kind: "opp_discard" }
  | { kind: "opp_public_action"; actionId: number };

function cardsToCounts(cards: readonly string[]): Int32Array {
  const c = new Int32Array(NUM_GEISHAS);
  for (let i = 0; i < cards.length; i++) {
    const ch = cards[i];
    if (ch in CARD_TO_IDX) c[CARD_TO_IDX[ch as Card]] += 1;
  }
  return c;
}

/**
 * Incremental POV-observable Hanamikoji state with NO `_full_history`,
 * NO opponent hand/secret/discards, and NO deck order.
 * Mirrors `../hanamikoji-ataraxos/analysis_engine.py:POVState`.
 */
export class POVState {
  readonly pov: number;
  roundNumber = 0;
  startPlayerId = 0;
  activePlayer = 0;
  isDrawing = true;
  phase: "await_deal" | "active" | "round_end" | "terminal" = "await_deal";
  favor: number[] = [0, 0, 0, 0, 0, 0, 0];
  tokensUsed: [[boolean, boolean, boolean, boolean], [boolean, boolean, boolean, boolean]] = [
    [false, false, false, false],
    [false, false, false, false],
  ];
  influences: [number[], number[]] = [
    [0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0],
  ];
  povHand: Card[] = [];
  povSecret: Card | null = null;
  povDiscards: Card[] = [];
  giftChoices: Card[] | null = null;
  competitionChoices: [Card[], Card[]] | null = null;
  tracker = new TraceTracker();
  pendingGift: PendingGift = null;
  pendingComp: PendingComp = null;
  oppDrawsTotal = 0;
  publicOppRaw: RawOppStep[] = [];
  actionCtr = 12; // after 12 dealing chance steps

  constructor(pov: number) {
    this.pov = pov;
  }

  get opp(): number {
    return 1 - this.pov;
  }

  applyEvent(ev: PovEvent): void {
    switch (ev.kind) {
      case "round_start":
        this.startRound(ev.roundNumber, ev.startPlayerId, ev.favor, ev.botHand);
        return;
      case "pov_draw":
        this.recordPovDraw(ev.card);
        return;
      case "opp_draw":
        this.recordOppDraw();
        return;
      case "pov_action":
        this.recordPovAction(ev.actionId);
        return;
      case "opp_secret":
        this.recordOppSecret();
        return;
      case "opp_discard":
        this.recordOppDiscard();
        return;
      case "opp_public_action":
        this.recordOppPublicAction(ev.actionId);
        return;
    }
  }

  startRound(
    roundNumber: number,
    startPlayerId: number,
    favor: readonly number[],
    botHand: readonly Card[]
  ): void {
    this.roundNumber = roundNumber;
    this.startPlayerId = startPlayerId;
    this.activePlayer = startPlayerId;
    this.isDrawing = true;
    this.phase = "active";
    this.favor = favor.slice();
    this.tokensUsed = [
      [false, false, false, false],
      [false, false, false, false],
    ];
    this.influences = [
      [0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0],
    ];
    this.povHand = [...botHand];
    this.povSecret = null;
    this.povDiscards = [];
    this.giftChoices = null;
    this.competitionChoices = null;
    this.tracker.reset();
    if (this.pov === 0) {
      this.tracker.recordDeal(botHand, []);
    } else {
      this.tracker.recordDeal([], botHand);
    }
    this.pendingGift = null;
    this.pendingComp = null;
    this.oppDrawsTotal = 0;
    this.publicOppRaw = [];
    this.actionCtr = 12;
  }

  recordPovDraw(card: Card): void {
    this.povHand.push(card);
    this.isDrawing = false;
    this.tracker.recordDraw(this.pov, card);
    this.actionCtr += 1;
  }

  recordOppDraw(): void {
    this.oppDrawsTotal += 1;
    this.isDrawing = false;
    this.tracker.recordDraw(this.opp, "");
    this.actionCtr += 1;
  }

  private recordPublicOppStep(
    actionType: ActionType,
    publicAction: number | null,
    pubAt: Int32Array
  ): void {
    const oppTr = redactOppPrivateTracker(this.tracker, this.pov);
    const traceLen = oppTr.length;
    const oppSanTrace = sanitizeTrace(oppTr.toTrace(this.opp), traceLen);
    this.publicOppRaw.push(
      makeRawOppStep({
        prefixState: this.toTemplateState(),
        oppSanTrace,
        oppSanTraceLen: traceLen,
        publicAction,
        actionType,
        drawsSoFar: this.oppDrawsTotal,
        secBefore: this.tokensUsed[this.opp][0],
        discBefore: this.tokensUsed[this.opp][1],
        pubAt,
      })
    );
  }

  private checkRoundEnd(): void {
    const t0 = this.tokensUsed[0];
    const t1 = this.tokensUsed[1];
    if (
      t0[0] &&
      t0[1] &&
      t0[2] &&
      t0[3] &&
      t1[0] &&
      t1[1] &&
      t1[2] &&
      t1[3] &&
      this.giftChoices === null &&
      this.competitionChoices === null
    ) {
      this.isDrawing = false;
      this.phase = "round_end";
    }
  }

  recordPovAction(actionId: number): void {
    const { actionType, choices } = decodeAction(actionId);
    const used = this.tokensUsed[this.pov];

    if (
      actionType === ActionType.SECRET ||
      actionType === ActionType.DISCARD ||
      actionType === ActionType.GIFT ||
      actionType === ActionType.COMPETITION
    ) {
      const cards = choices as Card[];
      for (const c of cards) {
        const idx = this.povHand.indexOf(c);
        if (idx === -1) {
          throw new Error(`POVState: card ${c} not in bot hand`);
        }
        this.povHand.splice(idx, 1);
      }
      if (actionType === ActionType.SECRET) {
        this.povSecret = cards[0];
        this.tracker.recordSecret(this.pov, cards[0]);
        this.isDrawing = true;
        used[0] = true;
      } else if (actionType === ActionType.DISCARD) {
        this.povDiscards = [...cards];
        this.tracker.recordDiscard(this.pov, cards);
        this.isDrawing = true;
        used[1] = true;
      } else if (actionType === ActionType.GIFT) {
        this.giftChoices = [...cards];
        this.pendingGift = [this.pov, [...cards]];
        used[2] = true;
      } else {
        this.competitionChoices = [
          [cards[0], cards[1]],
          [cards[2], cards[3]],
        ];
        this.pendingComp = [this.pov, [cards[0], cards[1]], [cards[2], cards[3]]];
        used[3] = true;
      }
      this.activePlayer = this.opp;
    } else {
      this.applyResponse(this.pov, actionType, choices[0]);
    }

    this.checkRoundEnd();
    if (this.phase === "active") this.actionCtr += 1;
  }

  recordOppSecret(): void {
    this.recordPublicOppStep(ActionType.SECRET, null, new Int32Array(NUM_GEISHAS));
    this.tokensUsed[this.opp][0] = true;
    this.isDrawing = true;
    this.tracker.recordSecret(this.opp, "");
    this.activePlayer = this.pov;
    this.checkRoundEnd();
    if (this.phase === "active") this.actionCtr += 1;
  }

  recordOppDiscard(): void {
    this.recordPublicOppStep(ActionType.DISCARD, null, new Int32Array(NUM_GEISHAS));
    this.tokensUsed[this.opp][1] = true;
    this.isDrawing = true;
    this.tracker.recordDiscard(this.opp, []);
    this.activePlayer = this.pov;
    this.checkRoundEnd();
    if (this.phase === "active") this.actionCtr += 1;
  }

  recordOppPublicAction(actionId: number): void {
    const { actionType, choices } = decodeAction(actionId);
    if (actionType === ActionType.SECRET || actionType === ActionType.DISCARD) {
      throw new Error(
        `POVState: opponent private action (${ActionType[actionType]}) must not pass actionId`
      );
    }

    const pubAt =
      actionType === ActionType.GIFT || actionType === ActionType.COMPETITION
        ? cardsToCounts(choices)
        : new Int32Array(NUM_GEISHAS);
    this.recordPublicOppStep(actionType, actionId, pubAt);

    const used = this.tokensUsed[this.opp];
    if (actionType === ActionType.GIFT) {
      const cards = choices as Card[];
      this.giftChoices = [...cards];
      this.pendingGift = [this.opp, [...cards]];
      used[2] = true;
      this.activePlayer = this.pov;
    } else if (actionType === ActionType.COMPETITION) {
      const cards = choices as Card[];
      this.competitionChoices = [
        [cards[0], cards[1]],
        [cards[2], cards[3]],
      ];
      this.pendingComp = [this.opp, [cards[0], cards[1]], [cards[2], cards[3]]];
      used[3] = true;
      this.activePlayer = this.pov;
    } else {
      this.applyResponse(this.opp, actionType, choices[0]);
    }

    this.checkRoundEnd();
    if (this.phase === "active") this.actionCtr += 1;
  }

  private applyResponse(responder: number, actionType: ActionType, choice: string): void {
    let chosen: Card[];
    let remain: Card[];
    if (actionType === ActionType.RESPOND_GIFT) {
      if (this.giftChoices === null) throw new Error("POVState: no active giftChoices");
      const idx = this.giftChoices.indexOf(choice as Card);
      if (idx === -1) throw new Error(`POVState: ${choice} not in giftChoices`);
      chosen = [this.giftChoices[idx]];
      remain = [...this.giftChoices.slice(0, idx), ...this.giftChoices.slice(idx + 1)];
      if (this.pendingGift !== null) {
        this.tracker.recordGift(this.pendingGift[0], this.pendingGift[1], choice);
        this.pendingGift = null;
      }
      this.giftChoices = null;
    } else {
      if (this.competitionChoices === null) {
        throw new Error("POVState: no active competitionChoices");
      }
      if (choice === "L") {
        chosen = this.competitionChoices[0];
        remain = this.competitionChoices[1];
      } else {
        chosen = this.competitionChoices[1];
        remain = this.competitionChoices[0];
      }
      if (this.pendingComp !== null) {
        this.tracker.recordCompetition(
          this.pendingComp[0],
          this.pendingComp[1],
          this.pendingComp[2],
          choice
        );
        this.pendingComp = null;
      }
      this.competitionChoices = null;
    }

    const infSelf = this.influences[responder];
    const infOpp = this.influences[1 - responder];
    for (const c of chosen) infSelf[CARD_TO_IDX[c]] += 1;
    for (const c of remain) infOpp[CARD_TO_IDX[c]] += 1;
    this.isDrawing = true;
  }

  buildOppSteps(): OppStep[] {
    return buildOppSteps(this.publicOppRaw, this.oppDrawsTotal, this.tokensUsed[this.opp]);
  }

  /**
   * Build a `HanamikojiState` template with EMPTY opponent hidden slots & zeroed deck.
   * Used solely for `fillObs80`, `enumerateWorlds`, `worldDealLogPrior`, and transient
   * per-simulation `determinize()` calls.
   */
  toTemplateState(): HanamikojiState {
    const s = new HanamikojiState({
      initialFavor: this.favor,
      startPlayerId: this.startPlayerId,
    });
    s.roundNumber = this.roundNumber;
    s.startPlayerId = this.startPlayerId;
    s.activeHuman = this.activePlayer;
    s.dealingDone = this.phase !== "await_deal";
    s.isDrawing = this.phase === "active" ? this.isDrawing : false;
    s.gameOver = this.phase === "terminal";
    s.tokensUsed = [
      [
        this.tokensUsed[0][0],
        this.tokensUsed[0][1],
        this.tokensUsed[0][2],
        this.tokensUsed[0][3],
      ],
      [
        this.tokensUsed[1][0],
        this.tokensUsed[1][1],
        this.tokensUsed[1][2],
        this.tokensUsed[1][3],
      ],
    ];
    s.hands = [[], []];
    s.hands[this.pov] = [...this.povHand].sort();
    s.secrets = [null, null];
    s.secrets[this.pov] = this.povSecret;
    s.discards = [null, null];
    s.discards[this.pov] = this.povDiscards.length > 0 ? [...this.povDiscards].sort() : null;
    s.influences = [this.influences[0].slice(), this.influences[1].slice()];
    s.giftChoices = this.giftChoices ? [...this.giftChoices] : null;
    s.competitionChoices = this.competitionChoices
      ? [[...this.competitionChoices[0]], [...this.competitionChoices[1]]]
      : null;
    s.deckCounts = [0, 0, 0, 0, 0, 0, 0];
    s.actionCtr = this.actionCtr;
    s.fullHistory = [];
    return s;
  }
}

export function buildPovStateFromEvents(pov: number, events: readonly PovEvent[]): POVState {
  const ps = new POVState(pov);
  for (const ev of events) {
    ps.applyEvent(ev);
  }
  return ps;
}
