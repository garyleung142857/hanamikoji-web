import {
  ActionType,
  CARD_TO_IDX,
  CARDS,
  type Card,
  COMPETITION_IDS,
  DECK_COUNTS_INIT,
  DECK_POINT,
  decodeAction,
  legalActionIdsByActionType,
  NUM_GEISHAS,
  PLAYER_CHANCE,
  PLAYER_TERMINAL,
  respondGiftIds,
  TOKENS_CORRESPONDING_ACTIONS,
} from "./constants";

export interface HanamikojiStateOptions {
  initialFavor?: readonly number[] | null;
  singleRound?: boolean;
  startPlayerId?: number;
}

export interface SerializedHanamikojiState {
  favor: number[];
  gameRewards: [number, number];
  gameOver: boolean;
  singleRound: boolean;
  startPlayerId: number;
  roundNumber: number;
  actionCtr: number;
  activeHuman: number;
  isDrawing: boolean;
  dealingDone: boolean;
  fullHistory: number[];
  hands: [Card[], Card[]];
  tokensUsed: [[boolean, boolean, boolean, boolean], [boolean, boolean, boolean, boolean]];
  secrets: [Card | null, Card | null];
  discards: [Card[] | null, Card[] | null];
  deckCounts: number[];
  influences: [number[], number[]];
  giftChoices: Card[] | null;
  competitionChoices: [Card[], Card[]] | null;
}

export class HanamikojiState {
  favor: number[];
  gameRewards: [number, number];
  gameOver: boolean;
  singleRound: boolean;
  skipConclude: boolean;
  startPlayerId: number;
  roundNumber: number;
  fullHistory: number[];

  tokensUsed!: [[boolean, boolean, boolean, boolean], [boolean, boolean, boolean, boolean]];
  activeHuman!: number;
  hands!: [Card[], Card[]];
  deckCounts!: number[]; // indexed by CARD_TO_IDX
  influences!: [number[], number[]]; // indexed by CARD_TO_IDX
  giftChoices!: Card[] | null;
  competitionChoices!: [Card[], Card[]] | null;
  secrets!: [Card | null, Card | null];
  discards!: [Card[] | null, Card[] | null];
  actionCtr!: number;
  dealingDone!: boolean;
  isDrawing!: boolean;

  constructor(options: HanamikojiStateOptions = {}) {
    this.favor = options.initialFavor ? [...options.initialFavor] : [0, 0, 0, 0, 0, 0, 0];
    this.gameRewards = [0, 0];
    this.gameOver = false;
    this.singleRound = options.singleRound ?? false;
    this.skipConclude = false;
    this.roundNumber = 0;
    this.fullHistory = [];
    // Matches Python: start_player_id starts at 1 so _start_new_round() flips to 0.
    this.startPlayerId =
      options.startPlayerId !== undefined ? 1 - options.startPlayerId : 1;
    this.startNewRound();
  }

  private startNewRound(): void {
    this.tokensUsed = [
      [false, false, false, false],
      [false, false, false, false],
    ];
    this.startPlayerId = 1 - this.startPlayerId;
    this.activeHuman = this.startPlayerId;
    this.hands = [[], []];
    this.deckCounts = [...DECK_COUNTS_INIT];
    this.influences = [
      [0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0],
    ];
    this.giftChoices = null;
    this.competitionChoices = null;
    this.secrets = [null, null];
    this.discards = [null, null];
    this.actionCtr = 0;
    this.dealingDone = false;
    this.isDrawing = false;
  }

  isDealing(): boolean {
    return !this.dealingDone;
  }

  isChanceNode(): boolean {
    return !this.gameOver && (this.isDealing() || this.isDrawing);
  }

  isTerminal(): boolean {
    return this.gameOver;
  }

  currentPlayer(): number {
    if (this.gameOver) return PLAYER_TERMINAL;
    if (this.isDealing() || this.isDrawing) return PLAYER_CHANCE;
    return this.activeHuman;
  }

  returns(): [number, number] {
    return [this.gameRewards[0], this.gameRewards[1]];
  }

  history(): readonly number[] {
    return this.fullHistory;
  }

  chanceOutcomes(): Array<[number, number]> {
    if (!this.isChanceNode()) {
      throw new Error("chanceOutcomes() called on non-chance state");
    }
    let total = 0;
    for (let i = 0; i < NUM_GEISHAS; i++) total += this.deckCounts[i];
    const out: Array<[number, number]> = [];
    for (let i = 0; i < NUM_GEISHAS; i++) {
      const cnt = this.deckCounts[i];
      if (cnt > 0) out.push([i, cnt / total]);
    }
    return out;
  }

  legalActions(player?: number): number[] {
    const p = player ?? this.currentPlayer();
    if (p === PLAYER_TERMINAL || p === PLAYER_CHANCE) return [];
    if (this.giftChoices !== null) {
      return respondGiftIds(this.giftChoices);
    }
    if (this.competitionChoices !== null) {
      return [...COMPETITION_IDS];
    }
    const actions: number[] = [];
    const hand = this.hands[p];
    const used = this.tokensUsed[p];
    for (let t = 0; t < 4; t++) {
      if (!used[t]) {
        const ids = legalActionIdsByActionType(TOKENS_CORRESPONDING_ACTIONS[t], hand);
        for (let i = 0; i < ids.length; i++) actions.push(ids[i]);
      }
    }
    actions.sort((a, b) => a - b);
    return actions;
  }

  applyAction(action: number): void {
    this.fullHistory.push(action);
    const currentHand = this.hands[this.activeHuman];

    if (this.isChanceNode()) {
      const card = CARDS[action];
      if (card === undefined) {
        throw new Error(`Invalid chance action: ${action}`);
      }
      currentHand.push(card);
      this.deckCounts[action] -= 1;
      if (this.isDealing()) {
        this.activeHuman = 1 - this.activeHuman;
        if (this.hands[0].length + this.hands[1].length === 12) {
          this.dealingDone = true;
          this.isDrawing = true;
        }
      } else {
        this.isDrawing = false;
      }
    } else {
      const { actionType, choices } = decodeAction(action);
      const used = this.tokensUsed[this.activeHuman];

      if (
        actionType === ActionType.SECRET ||
        actionType === ActionType.DISCARD ||
        actionType === ActionType.GIFT ||
        actionType === ActionType.COMPETITION
      ) {
        const cards = choices as Card[];
        for (let i = 0; i < cards.length; i++) {
          const idx = currentHand.indexOf(cards[i]);
          if (idx === -1) {
            throw new Error(`Card ${cards[i]} not in player ${this.activeHuman} hand`);
          }
          currentHand.splice(idx, 1);
        }
        if (actionType === ActionType.SECRET) {
          this.secrets[this.activeHuman] = cards[0];
          this.isDrawing = true;
          used[0] = true;
        } else if (actionType === ActionType.DISCARD) {
          this.discards[this.activeHuman] = cards;
          this.isDrawing = true;
          used[1] = true;
        } else if (actionType === ActionType.GIFT) {
          this.giftChoices = [...cards];
          used[2] = true;
        } else {
          this.competitionChoices = [
            [cards[0], cards[1]],
            [cards[2], cards[3]],
          ];
          used[3] = true;
        }
        this.activeHuman = 1 - this.activeHuman;
      } else {
        let chosen: Card[];
        let remain: Card[];
        const c = choices[0];
        if (actionType === ActionType.RESPOND_GIFT) {
          if (this.giftChoices === null) {
            throw new Error("RESPOND_GIFT with no active giftChoices");
          }
          const idx = this.giftChoices.indexOf(c as Card);
          if (idx === -1) {
            throw new Error(`RESPOND_GIFT card ${c} not in giftChoices`);
          }
          chosen = [this.giftChoices[idx]];
          remain = [
            ...this.giftChoices.slice(0, idx),
            ...this.giftChoices.slice(idx + 1),
          ];
          this.giftChoices = null;
        } else {
          if (this.competitionChoices === null) {
            throw new Error("RESPOND_COMPETITION with no active competitionChoices");
          }
          if (c === "L") {
            chosen = this.competitionChoices[0];
            remain = this.competitionChoices[1];
          } else {
            chosen = this.competitionChoices[1];
            remain = this.competitionChoices[0];
          }
          this.competitionChoices = null;
        }
        const infSelf = this.influences[this.activeHuman];
        const infOpp = this.influences[1 - this.activeHuman];
        for (let i = 0; i < chosen.length; i++) infSelf[CARD_TO_IDX[chosen[i]]] += 1;
        for (let i = 0; i < remain.length; i++) infOpp[CARD_TO_IDX[remain[i]]] += 1;
        this.isDrawing = true;
      }
    }

    if (
      !this.skipConclude &&
      this.allTokensUsed() &&
      this.giftChoices === null &&
      this.competitionChoices === null
    ) {
      this.concludeRound();
      return;
    }
    this.actionCtr += 1;
  }

  private allTokensUsed(): boolean {
    const t0 = this.tokensUsed[0];
    const t1 = this.tokensUsed[1];
    return t0[0] && t0[1] && t0[2] && t0[3] && t1[0] && t1[1] && t1[2] && t1[3];
  }

  concludeRound(): void {
    let p0Points = 0;
    let p1Points = 0;
    let p0Control = 0;
    let p1Control = 0;
    const inf0 = this.influences[0];
    const inf1 = this.influences[1];
    if (this.secrets[0] !== null) inf0[CARD_TO_IDX[this.secrets[0]]] += 1;
    if (this.secrets[1] !== null) inf1[CARD_TO_IDX[this.secrets[1]]] += 1;

    for (let i = 0; i < NUM_GEISHAS; i++) {
      if (inf0[i] > inf1[i]) {
        this.favor[i] = -1;
      } else if (inf0[i] < inf1[i]) {
        this.favor[i] = 1;
      }

      const pt = DECK_POINT[CARDS[i]];
      if (this.favor[i] === -1) {
        p0Points += pt;
        p0Control += 1;
      } else if (this.favor[i] === 1) {
        p1Points += pt;
        p1Control += 1;
      }
    }

    if (this.singleRound) {
      this.gameOver = true;
    } else if (p0Points >= 11) {
      this.gameRewards = [1, -1];
      this.gameOver = true;
    } else if (p1Points >= 11) {
      this.gameRewards = [-1, 1];
      this.gameOver = true;
    } else if (p0Control >= 4) {
      this.gameRewards = [1, -1];
      this.gameOver = true;
    } else if (p1Control >= 4) {
      this.gameRewards = [-1, 1];
      this.gameOver = true;
    } else {
      this.roundNumber += 1;
      this.startNewRound();
    }
  }

  clone(): HanamikojiState {
    const s = Object.create(HanamikojiState.prototype) as HanamikojiState;
    s.favor = this.favor.slice();
    s.gameRewards = [this.gameRewards[0], this.gameRewards[1]];
    s.gameOver = this.gameOver;
    s.singleRound = this.singleRound;
    s.skipConclude = false;
    s.startPlayerId = this.startPlayerId;
    s.roundNumber = this.roundNumber;
    s.actionCtr = this.actionCtr;
    s.activeHuman = this.activeHuman;
    s.isDrawing = this.isDrawing;
    s.dealingDone = this.dealingDone;
    s.fullHistory = this.fullHistory.slice();
    s.hands = [this.hands[0].slice(), this.hands[1].slice()];
    s.tokensUsed = [
      [this.tokensUsed[0][0], this.tokensUsed[0][1], this.tokensUsed[0][2], this.tokensUsed[0][3]],
      [this.tokensUsed[1][0], this.tokensUsed[1][1], this.tokensUsed[1][2], this.tokensUsed[1][3]],
    ];
    s.secrets = [this.secrets[0], this.secrets[1]];
    s.discards = [
      this.discards[0] ? this.discards[0].slice() : null,
      this.discards[1] ? this.discards[1].slice() : null,
    ];
    s.deckCounts = this.deckCounts.slice();
    s.influences = [this.influences[0].slice(), this.influences[1].slice()];
    s.giftChoices = this.giftChoices ? this.giftChoices.slice() : null;
    s.competitionChoices = this.competitionChoices
      ? [this.competitionChoices[0].slice(), this.competitionChoices[1].slice()]
      : null;
    return s;
  }

  toJSON(): SerializedHanamikojiState {
    return {
      favor: this.favor.slice(),
      gameRewards: [this.gameRewards[0], this.gameRewards[1]],
      gameOver: this.gameOver,
      singleRound: this.singleRound,
      startPlayerId: this.startPlayerId,
      roundNumber: this.roundNumber,
      actionCtr: this.actionCtr,
      activeHuman: this.activeHuman,
      isDrawing: this.isDrawing,
      dealingDone: this.dealingDone,
      fullHistory: this.fullHistory.slice(),
      hands: [this.hands[0].slice(), this.hands[1].slice()],
      tokensUsed: [
        [this.tokensUsed[0][0], this.tokensUsed[0][1], this.tokensUsed[0][2], this.tokensUsed[0][3]],
        [this.tokensUsed[1][0], this.tokensUsed[1][1], this.tokensUsed[1][2], this.tokensUsed[1][3]],
      ],
      secrets: [this.secrets[0], this.secrets[1]],
      discards: [
        this.discards[0] ? this.discards[0].slice() : null,
        this.discards[1] ? this.discards[1].slice() : null,
      ],
      deckCounts: this.deckCounts.slice(),
      influences: [this.influences[0].slice(), this.influences[1].slice()],
      giftChoices: this.giftChoices ? this.giftChoices.slice() : null,
      competitionChoices: this.competitionChoices
        ? [this.competitionChoices[0].slice(), this.competitionChoices[1].slice()]
        : null,
    };
  }

  static fromJSON(data: SerializedHanamikojiState): HanamikojiState {
    const s = Object.create(HanamikojiState.prototype) as HanamikojiState;
    s.favor = data.favor.slice();
    s.gameRewards = [data.gameRewards[0], data.gameRewards[1]];
    s.gameOver = data.gameOver;
    s.singleRound = data.singleRound;
    s.skipConclude = false;
    s.startPlayerId = data.startPlayerId;
    s.roundNumber = data.roundNumber;
    s.actionCtr = data.actionCtr;
    s.activeHuman = data.activeHuman;
    s.isDrawing = data.isDrawing;
    s.dealingDone = data.dealingDone;
    s.fullHistory = data.fullHistory.slice();
    s.hands = [data.hands[0].slice(), data.hands[1].slice()];
    s.tokensUsed = [
      [data.tokensUsed[0][0], data.tokensUsed[0][1], data.tokensUsed[0][2], data.tokensUsed[0][3]],
      [data.tokensUsed[1][0], data.tokensUsed[1][1], data.tokensUsed[1][2], data.tokensUsed[1][3]],
    ];
    s.secrets = [data.secrets[0], data.secrets[1]];
    s.discards = [
      data.discards[0] ? data.discards[0].slice() : null,
      data.discards[1] ? data.discards[1].slice() : null,
    ];
    s.deckCounts = data.deckCounts.slice();
    s.influences = [data.influences[0].slice(), data.influences[1].slice()];
    s.giftChoices = data.giftChoices ? data.giftChoices.slice() : null;
    s.competitionChoices = data.competitionChoices
      ? [data.competitionChoices[0].slice(), data.competitionChoices[1].slice()]
      : null;
    return s;
  }

  /** Compact POV information-state key matching Python format_state_to_string(mode="key"). */
  formatKey(player: number): string {
    const gc = this.giftChoices === null ? "" : this.giftChoices.join("/");
    const cc =
      this.competitionChoices === null
        ? ""
        : `${this.competitionChoices[0].join("")}/${this.competitionChoices[1].join("")}`;
    const secret = this.secrets[player] ?? "_";
    const discards = this.discards[player] ? this.discards[player]!.join("") : "";
    const tokens = this.tokensUsed[player].map((t) => (t ? "x" : ".")).join("");
    const handSorted = [...this.hands[player]].sort().join("");
    const ctr = String(this.actionCtr).padStart(2, "0");
    return `P${player + 1}${ctr}|h${handSorted}|t${tokens}|s${secret}|d${discards}|g${gc}|c${cc}`;
  }

  influencesAsRecord(player: number): Record<string, number> {
    const out: Record<string, number> = {};
    const inf = this.influences[player];
    for (let i = 0; i < NUM_GEISHAS; i++) {
      if (inf[i] > 0) out[CARDS[i]] = inf[i];
    }
    return out;
  }

  deckCountsAsRecord(): Record<string, number> {
    const out: Record<string, number> = {};
    for (let i = 0; i < NUM_GEISHAS; i++) {
      out[CARDS[i]] = this.deckCounts[i];
    }
    return out;
  }
}

export function isRoundBoundary(state: HanamikojiState): boolean {
  if (state.giftChoices !== null || state.competitionChoices !== null) return false;
  for (let p = 0; p < 2; p++) {
    const t = state.tokensUsed[p];
    if (t[0] || t[1] || t[2] || t[3]) return false;
  }
  return true;
}

export function makeReplayState(state: HanamikojiState): HanamikojiState {
  if (state.singleRound) {
    return new HanamikojiState({ singleRound: true, startPlayerId: state.startPlayerId });
  }
  return new HanamikojiState();
}
