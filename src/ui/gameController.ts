import type { BotWorkerRequest, BotWorkerResponse } from "../ai/botWorker";
import { buildPovStateFromEvents, type PovEvent } from "../ai/povState";
import { pickSimpleBotAction } from "../ai/simpleBot";
import {
  ActionType,
  CARD_TO_IDX,
  CARDS,
  type Card,
  DECK_POINT,
  decodeAction,
  NUM_GEISHAS,
} from "../core/constants";
import { HanamikojiState, type SerializedHanamikojiState } from "../core/engine";
import { CARD_META } from "./cardArt";
import type { LogEvent } from "./i18n";
import {
  type BotStatus,
  DEFAULT_DIFFICULTY_ID,
  DEFAULT_MODEL_ID,
  DIFFICULTY_PRESETS,
  type DifficultyPreset,
  type GamePhase,
  type MatchSettings,
  type RoundRevealSummary,
} from "./types";

const SETTINGS_KEY = "hanamikoji_web_settings_v1";
const SAVE_KEY = "hanamikoji_web_save_v1";
const ACTION_PAUSE_MS = 1000;
const DRAW_PAUSE_MS = 1000;
const CHOICE_HIGHLIGHT_MS = 1000;

export type OfferHighlight =
  | { by: "bot" | "human"; kind: "gift"; cards: Card[]; chosenIdx: number }
  | { by: "bot" | "human"; kind: "competition"; piles: [Card[], Card[]]; chosenSide: "L" | "R" };

interface SavedMatch {
  version: 1;
  phase: "playing" | "round_reveal";
  humanSeat: number;
  state: SerializedHanamikojiState;
  botEvents: PovEvent[];
  lastLog: string;
  lastLogEvent?: LogEvent | null;
  reveal: RoundRevealSummary | null;
  lastThinkMs: number | null;
}

export function loadSettings(): MatchSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MatchSettings>;
      if (parsed.seat === "first" || parsed.seat === "second" || parsed.seat === "random") {
        const difficulty =
          parsed.difficulty && DIFFICULTY_PRESETS.some((p) => p.id === parsed.difficulty)
            ? parsed.difficulty
            : DEFAULT_DIFFICULTY_ID;
        return { difficulty, seat: parsed.seat };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { difficulty: DEFAULT_DIFFICULTY_ID, seat: "first" };
}

export function saveSettings(settings: MatchSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function saveMatch(saved: SavedMatch): void {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(saved));
  } catch {
    // ignore storage errors
  }
}

function clearSavedMatch(): void {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch {
    // ignore storage errors
  }
}

function loadSavedMatch(): SavedMatch | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedMatch>;
    if (
      parsed.version !== 1 ||
      (parsed.phase !== "playing" && parsed.phase !== "round_reveal") ||
      (parsed.humanSeat !== 0 && parsed.humanSeat !== 1) ||
      !parsed.state ||
      !Array.isArray(parsed.state.favor) ||
      parsed.state.favor.length !== NUM_GEISHAS ||
      !Array.isArray(parsed.state.hands) ||
      parsed.state.hands.length !== 2 ||
      !Array.isArray(parsed.state.tokensUsed) ||
      parsed.state.tokensUsed.length !== 2 ||
      !Array.isArray(parsed.botEvents) ||
      typeof parsed.lastLog !== "string"
    ) {
      return null;
    }
    if (parsed.phase === "round_reveal" && !parsed.reveal) return null;
    return {
      version: 1,
      phase: parsed.phase,
      humanSeat: parsed.humanSeat,
      state: parsed.state,
      botEvents: parsed.botEvents,
      lastLog: parsed.lastLog,
      lastLogEvent: parsed.lastLogEvent ?? null,
      reveal: parsed.reveal ?? null,
      lastThinkMs: typeof parsed.lastThinkMs === "number" ? parsed.lastThinkMs : null,
    };
  } catch {
    return null;
  }
}

export function computeScores(favor: readonly number[]): {
  points: [number, number];
  controlled: [number, number];
} {
  let p0Pts = 0;
  let p1Pts = 0;
  let p0Cnt = 0;
  let p1Cnt = 0;
  for (let i = 0; i < NUM_GEISHAS; i++) {
    const pt = DECK_POINT[CARDS[i]];
    if (favor[i] === -1) {
      p0Pts += pt;
      p0Cnt += 1;
    } else if (favor[i] === 1) {
      p1Pts += pt;
      p1Cnt += 1;
    }
  }
  return { points: [p0Pts, p1Pts], controlled: [p0Cnt, p1Cnt] };
}

function describeAction(actorLabel: string, actionId: number, revealPrivate: boolean): string {
  const { actionType, choices } = decodeAction(actionId);
  const label = (c: string) => CARD_META[c as Card]?.label ?? c;
  switch (actionType) {
    case ActionType.SECRET:
      return revealPrivate
        ? `${actorLabel} hid ${label(choices[0])} as Secret`
        : `${actorLabel} played Secret`;
    case ActionType.DISCARD:
      return revealPrivate
        ? `${actorLabel} discarded ${label(choices[0])} & ${label(choices[1])}`
        : `${actorLabel} played Discard`;
    case ActionType.GIFT:
      return `${actorLabel} offered Gift: ${choices.map(label).join(", ")}`;
    case ActionType.COMPETITION:
      return `${actorLabel} offered Comp: [${label(choices[0])}, ${label(choices[1])}] vs [${label(choices[2])}, ${label(choices[3])}]`;
    case ActionType.RESPOND_GIFT:
      return `${actorLabel} took ${label(choices[0])}`;
    case ActionType.RESPOND_COMPETITION:
      return `${actorLabel} took ${choices[0] === "L" ? "Left" : "Right"} pair`;
  }
}

function sampleChanceAction(state: HanamikojiState): number {
  const outcomes = state.chanceOutcomes();
  const r = Math.random();
  let cum = 0;
  for (let i = 0; i < outcomes.length; i++) {
    cum += outcomes[i][1];
    if (r < cum) return outcomes[i][0];
  }
  return outcomes[outcomes.length - 1][0];
}

export interface ControllerSnapshot {
  phase: GamePhase;
  settings: MatchSettings;
  canResume: boolean;
  humanSeat: number;
  botSeat: number;
  state: HanamikojiState | null;
  botStatus: BotStatus;
  offerHighlight: OfferHighlight | null;
  lastLog: string;
  lastLogEvent: LogEvent | null;
  errorMessage: string | null;
  errorCode: "illegal_move" | "worker_error" | null;
  reveal: RoundRevealSummary | null;
  lastThinkMs: number | null;
  matchWinner: number | null; // 0, 1, or null
  matchScores: { points: [number, number]; controlled: [number, number] };
}

export class GameController {
  private settings: MatchSettings;
  private phase: GamePhase = "setup";
  private savedPhase: "playing" | "round_reveal" | null = null;
  private humanSeat = 0;
  private state: HanamikojiState | null = null;
  private botEvents: PovEvent[] = [];
  private botStatus: BotStatus = { kind: "idle", label: "" };
  private offerHighlight: OfferHighlight | null = null;
  private lastLog = "";
  private lastLogEvent: LogEvent | null = null;
  private errorMessage: string | null = null;
  private errorCode: "illegal_move" | "worker_error" | null = null;
  private reveal: RoundRevealSummary | null = null;
  private lastThinkMs: number | null = null;
  private matchWinner: number | null = null;
  private requestSeq = 0;
  private activeRequestId: number | null = null;
  private worker: Worker | null = null;
  private readonly onChange: (snapshot: ControllerSnapshot) => void;
  private readonly baseUrl: string;
  private pendingBotTimer: number | null = null;
  private pendingStepTimer: number | null = null;
  private botTurnStartedAt = 0;

  constructor(onChange: (snapshot: ControllerSnapshot) => void) {
    this.onChange = onChange;
    this.settings = loadSettings();
    const saved = loadSavedMatch();
    if (saved) {
      this.savedPhase = saved.phase;
      this.humanSeat = saved.humanSeat;
      this.state = HanamikojiState.fromJSON(saved.state);
      this.botEvents = saved.botEvents;
      this.lastLog = saved.lastLog;
      this.lastLogEvent = saved.lastLogEvent ?? null;
      this.reveal = saved.reveal;
      this.lastThinkMs = saved.lastThinkMs;
    }
    this.baseUrl = new URL("./", window.location.href).href;
    // Lazy-init the ONNX worker only when an ISMCTS persona is selected or started.
    if (this.preset.engine === "ismcts") {
      this.ensureWorker();
    }
  }

  private get botSeat(): number {
    return 1 - this.humanSeat;
  }

  private get preset(): DifficultyPreset {
    return (
      DIFFICULTY_PRESETS.find((p) => p.id === this.settings.difficulty) ??
      DIFFICULTY_PRESETS.find((p) => p.id === DEFAULT_DIFFICULTY_ID) ??
      DIFFICULTY_PRESETS[0]
    );
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("../ai/botWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<BotWorkerResponse>) => {
      this.handleWorkerMessage(event.data);
    };
    worker.onerror = (err) => {
      this.errorMessage = err.message || "unknown error";
      this.errorCode = "worker_error";
      this.botStatus = { kind: "idle", label: "" };
      this.activeRequestId = null;
      this.emit();
    };
    this.worker = worker;
    return worker;
  }

  preload(): void {
    if (this.preset.engine !== "ismcts") return;
    const worker = this.ensureWorker();
    worker.postMessage({
      type: "preload",
      modelId: DEFAULT_MODEL_ID,
      baseUrl: this.baseUrl,
    } satisfies BotWorkerRequest);
  }

  updateSettings(patch: Partial<MatchSettings>): void {
    this.settings = { ...this.settings, ...patch };
    saveSettings(this.settings);
    if (patch.difficulty !== undefined && this.preset.engine === "ismcts") {
      this.preload();
    }
    this.emit();
  }

  openSetup(): void {
    this.cancelPendingSteps();
    if (this.phase === "playing" || this.phase === "round_reveal") {
      this.savedPhase = this.phase;
    } else if (this.phase === "match_over") {
      this.savedPhase = null;
      clearSavedMatch();
    }
    this.phase = "setup";
    this.errorMessage = null;
    this.errorCode = null;
    this.emit();
  }

  resumeMatch(): void {
    if (!this.state || !this.savedPhase) return;
    this.cancelPendingSteps();
    this.errorMessage = null;
    this.errorCode = null;
    this.phase = this.savedPhase;
    this.emit();
    if (this.phase === "playing") {
      this.scheduleNextStep();
    }
  }

  startMatch(): void {
    this.cancelPendingSteps();
    this.errorMessage = null;
    this.errorCode = null;
    this.reveal = null;
    this.matchWinner = null;
    this.lastThinkMs = null;

    if (this.settings.seat === "first") this.humanSeat = 0;
    else if (this.settings.seat === "second") this.humanSeat = 1;
    else this.humanSeat = Math.random() < 0.5 ? 0 : 1;

    this.state = new HanamikojiState();
    this.phase = "playing";
    this.savedPhase = "playing";
    this.dealCurrentRound();
    this.persistCurrentMatch();
    this.emit();
    this.scheduleNextStep();
  }

  startNextRound(): void {
    if (!this.state || this.phase !== "round_reveal") return;
    this.cancelPendingSteps();
    this.reveal = null;
    this.phase = "playing";
    this.savedPhase = "playing";
    this.dealCurrentRound();
    this.persistCurrentMatch();
    this.emit();
    this.scheduleNextStep();
  }

  private persistCurrentMatch(): void {
    if (!this.state || (this.phase !== "playing" && this.phase !== "round_reveal")) {
      this.savedPhase = null;
      clearSavedMatch();
      return;
    }
    this.savedPhase = this.phase;
    saveMatch({
      version: 1,
      phase: this.phase,
      humanSeat: this.humanSeat,
      state: this.state.toJSON(),
      botEvents: this.botEvents,
      lastLog: this.lastLog,
      lastLogEvent: this.lastLogEvent,
      reveal: this.reveal,
      lastThinkMs: this.lastThinkMs,
    });
  }

  private dealCurrentRound(): void {
    const state = this.state!;
    while (state.isDealing()) {
      state.applyAction(sampleChanceAction(state));
    }
    this.botEvents = [
      {
        kind: "round_start",
        roundNumber: state.roundNumber,
        startPlayerId: state.startPlayerId,
        favor: state.favor.slice(),
        botHand: state.hands[this.botSeat].slice(),
      },
    ];
    this.lastLogEvent = {
      kind: "round_start",
      roundNumber: state.roundNumber,
      humanStarts: state.startPlayerId === this.humanSeat,
    };
    this.lastLog =
      state.startPlayerId === this.humanSeat
        ? `Round ${state.roundNumber + 1} — You start`
        : `Round ${state.roundNumber + 1} — Bot starts`;
  }

  private isRoundFinished(state: HanamikojiState): boolean {
    return (
      state.tokensUsed[0].every(Boolean) &&
      state.tokensUsed[1].every(Boolean) &&
      state.giftChoices === null &&
      state.competitionChoices === null
    );
  }

  private drawOneChanceCard(): void {
    const state = this.state!;
    if (state.isTerminal() || !state.isChanceNode()) return;
    const preBot = state.hands[this.botSeat].length;
    const action = sampleChanceAction(state);
    state.applyAction(action);
    const postBot = state.hands[this.botSeat].length;
    if (postBot > preBot) {
      const drawn = state.hands[this.botSeat][postBot - 1];
      this.botEvents.push({ kind: "pov_draw", card: drawn });
    } else {
      // Never send the human's drawn card identity to the bot worker.
      this.botEvents.push({ kind: "opp_draw" });
      const humanHand = state.hands[this.humanSeat];
      const drawn = humanHand[humanHand.length - 1];
      if (drawn) {
        if (this.lastLogEvent) {
          this.lastLogEvent = { ...this.lastLogEvent, humanDrew: drawn };
        }
        const note = `You drew ${CARD_META[drawn].label}`;
        this.lastLog = this.lastLog ? `${this.lastLog} · ${note}` : note;
      }
    }
  }

  private finalizeFinishedRound(): void {
    const state = this.state!;
    const favorBefore = state.favor.slice();
    const secrets: [Card | null, Card | null] = [state.secrets[0], state.secrets[1]];
    const discards: [Card[] | null, Card[] | null] = [
      state.discards[0] ? state.discards[0].slice() : null,
      state.discards[1] ? state.discards[1].slice() : null,
    ];
    const influencesAfter: [number[], number[]] = [
      state.influences[0].slice(),
      state.influences[1].slice(),
    ];
    if (secrets[0]) influencesAfter[0][CARD_TO_IDX[secrets[0]]] += 1;
    if (secrets[1]) influencesAfter[1][CARD_TO_IDX[secrets[1]]] += 1;

    const roundNumber = state.roundNumber;
    state.concludeRound();
    const favorAfter = state.favor.slice();
    const { points, controlled } = computeScores(favorAfter);
    const gameOver = state.isTerminal();
    let winner: number | null = null;
    if (gameOver) {
      const ret = state.returns();
      if (ret[0] > ret[1]) winner = 0;
      else if (ret[1] > ret[0]) winner = 1;
      this.matchWinner = winner;
    }

    this.reveal = {
      roundNumber,
      secrets,
      discards,
      influencesAfter,
      favorBefore,
      favorAfter,
      points,
      controlled,
      gameOver,
      winner,
    };
    this.phase = gameOver ? "match_over" : "round_reveal";
  }

  private scheduleNextStep(): void {
    if (!this.state || this.phase !== "playing") return;
    if (this.pendingStepTimer !== null) {
      window.clearTimeout(this.pendingStepTimer);
      this.pendingStepTimer = null;
    }

    if (this.isRoundFinished(this.state)) {
      this.pendingStepTimer = window.setTimeout(() => {
        this.pendingStepTimer = null;
        if (!this.state || this.phase !== "playing") return;
        this.finalizeFinishedRound();
        this.persistCurrentMatch();
        this.emit();
      }, ACTION_PAUSE_MS);
      return;
    }

    if (!this.state.isTerminal() && this.state.isChanceNode()) {
      this.pendingStepTimer = window.setTimeout(() => {
        this.pendingStepTimer = null;
        if (!this.state || this.phase !== "playing") return;
        this.drawOneChanceCard();
        this.persistCurrentMatch();
        this.emit();
        this.scheduleNextStep();
      }, DRAW_PAUSE_MS);
      return;
    }

    this.maybeTriggerBot();
  }

  applyHumanAction(actionId: number, chosenGiftIdx?: number): void {
    if (!this.state || this.phase !== "playing") return;
    if (this.offerHighlight !== null) return;
    if (this.state.currentPlayer() !== this.humanSeat) return;

    const legal = this.state.legalActions(this.humanSeat);
    if (!legal.includes(actionId)) {
      this.errorMessage = "That move is not legal right now.";
      this.errorCode = "illegal_move";
      this.emit();
      return;
    }

    this.errorMessage = null;
    this.errorCode = null;
    const { actionType, choices } = decodeAction(actionId);

    const commitHumanMove = (): void => {
      if (!this.state || this.phase !== "playing") return;
      if (this.state.currentPlayer() !== this.humanSeat) return;
      this.offerHighlight = null;
      if (actionType === ActionType.SECRET) {
        this.botEvents.push({ kind: "opp_secret" });
      } else if (actionType === ActionType.DISCARD) {
        this.botEvents.push({ kind: "opp_discard" });
      } else {
        this.botEvents.push({ kind: "opp_public_action", actionId });
      }
      this.lastLogEvent = { kind: "action", byHuman: true, actionId };
      this.lastLog = describeAction("You", actionId, true);
      this.applyActionOnly(actionId);
      this.persistCurrentMatch();
      this.emit();
      this.scheduleNextStep();
    };

    if (actionType === ActionType.RESPOND_GIFT && this.state.giftChoices) {
      const cards = this.state.giftChoices.slice();
      const chosenIdx =
        chosenGiftIdx !== undefined && chosenGiftIdx >= 0 && chosenGiftIdx < cards.length
          ? chosenGiftIdx
          : cards.indexOf(choices[0] as Card);
      this.offerHighlight = { by: "human", kind: "gift", cards, chosenIdx };
      this.lastLogEvent = { kind: "action", byHuman: true, actionId };
      this.lastLog = describeAction("You", actionId, true);
      this.emit();
      this.pendingStepTimer = window.setTimeout(() => {
        this.pendingStepTimer = null;
        commitHumanMove();
      }, CHOICE_HIGHLIGHT_MS);
      return;
    }

    if (actionType === ActionType.RESPOND_COMPETITION && this.state.competitionChoices) {
      const piles: [Card[], Card[]] = [
        this.state.competitionChoices[0].slice(),
        this.state.competitionChoices[1].slice(),
      ];
      const chosenSide = choices[0] === "L" ? "L" : "R";
      this.offerHighlight = { by: "human", kind: "competition", piles, chosenSide };
      this.lastLogEvent = { kind: "action", byHuman: true, actionId };
      this.lastLog = describeAction("You", actionId, true);
      this.emit();
      this.pendingStepTimer = window.setTimeout(() => {
        this.pendingStepTimer = null;
        commitHumanMove();
      }, CHOICE_HIGHLIGHT_MS);
      return;
    }

    commitHumanMove();
  }

  private applyActionOnly(actionId: number): void {
    const state = this.state!;
    state.skipConclude = true;
    state.applyAction(actionId);
    state.skipConclude = false;
  }

  private cancelPendingSteps(): void {
    this.activeRequestId = null;
    if (this.pendingBotTimer !== null) {
      window.clearTimeout(this.pendingBotTimer);
      this.pendingBotTimer = null;
    }
    if (this.pendingStepTimer !== null) {
      window.clearTimeout(this.pendingStepTimer);
      this.pendingStepTimer = null;
    }
    this.botStatus = { kind: "idle", label: "" };
    this.offerHighlight = null;
  }

  private maybeTriggerBot(): void {
    if (!this.state || this.phase !== "playing") return;
    if (this.state.currentPlayer() !== this.botSeat) return;

    this.botTurnStartedAt = performance.now();
    const preset = this.preset;

    if (preset.engine === "random" || preset.engine === "heuristic") {
      this.activeRequestId = null;
      const t0 = performance.now();
      const povState = buildPovStateFromEvents(this.botSeat, this.botEvents);
      const actionId = pickSimpleBotAction(povState, preset.engine);
      const thinkMs = performance.now() - t0;
      this.botStatus = {
        kind: "thinking",
        code: "choosing",
        label: "Choosing…",
        progress: 1,
      };
      this.emit();
      this.scheduleBotMoveCommit(actionId, thinkMs);
      return;
    }

    const worker = this.ensureWorker();
    const requestId = ++this.requestSeq;
    this.activeRequestId = requestId;

    this.botStatus = {
      kind: "thinking",
      code: preset.simulations > 0 ? "thinking" : "choosing",
      label: preset.simulations > 0 ? "Thinking…" : "Choosing…",
      progress: 0,
    };
    this.emit();

    worker.postMessage({
      type: "search",
      requestId,
      modelId: DEFAULT_MODEL_ID,
      baseUrl: this.baseUrl,
      pov: this.botSeat,
      events: this.botEvents.slice(),
      config: {
        simulations: preset.simulations,
        beliefMode: preset.beliefMode,
        useResponseMask: preset.useResponseMask,
        maxWorlds: 20_000,
        maxHands: 256,
        maxZPerWorld: 28,
        likelihoodFloor: 1e-4,
        temperature: preset.temperature ?? 0,
        policyEpsilon: preset.policyEpsilon ?? 0,
        preferNoChoice: preset.preferNoChoice ?? false,
        valueBias: preset.valueBias ?? "none",
        valueBiasWeight: preset.valueBiasWeight ?? 0.45,
        roundEndMode: preset.roundEndMode ?? "standard",
      },
      includeTopMoves: false,
    } satisfies BotWorkerRequest);
  }

  private scheduleBotMoveCommit(actionId: number, thinkMs: number): void {
    const elapsed = performance.now() - this.botTurnStartedAt;
    const delay = Math.max(0, ACTION_PAUSE_MS - elapsed);
    this.pendingBotTimer = window.setTimeout(() => {
      this.pendingBotTimer = null;
      if (!this.state || this.phase !== "playing") return;
      if (this.state.currentPlayer() !== this.botSeat) return;

      const applyBotMove = (): void => {
        if (!this.state || this.phase !== "playing") return;
        if (this.state.currentPlayer() !== this.botSeat) return;
        this.offerHighlight = null;
        this.botEvents.push({ kind: "pov_action", actionId });
        this.lastLogEvent = { kind: "action", byHuman: false, actionId };
        this.lastLog = describeAction("Bot", actionId, false);
        this.applyActionOnly(actionId);
        this.persistCurrentMatch();
        this.emit();
        this.scheduleNextStep();
      };

      this.lastThinkMs = thinkMs;
      this.botStatus = { kind: "idle", label: "" };

      const decoded = decodeAction(actionId);
      if (decoded.actionType === ActionType.RESPOND_GIFT && this.state.giftChoices) {
        const cards = this.state.giftChoices.slice();
        const chosenIdx = cards.indexOf(decoded.choices[0] as Card);
        this.offerHighlight = { by: "bot", kind: "gift", cards, chosenIdx };
        this.lastLogEvent = { kind: "action", byHuman: false, actionId };
        this.lastLog = describeAction("Bot", actionId, false);
        this.emit();
        this.pendingStepTimer = window.setTimeout(() => {
          this.pendingStepTimer = null;
          applyBotMove();
        }, CHOICE_HIGHLIGHT_MS);
        return;
      }
      if (
        decoded.actionType === ActionType.RESPOND_COMPETITION &&
        this.state.competitionChoices
      ) {
        const piles: [Card[], Card[]] = [
          this.state.competitionChoices[0].slice(),
          this.state.competitionChoices[1].slice(),
        ];
        const chosenSide = decoded.choices[0] === "L" ? "L" : "R";
        this.offerHighlight = { by: "bot", kind: "competition", piles, chosenSide };
        this.lastLogEvent = { kind: "action", byHuman: false, actionId };
        this.lastLog = describeAction("Bot", actionId, false);
        this.emit();
        this.pendingStepTimer = window.setTimeout(() => {
          this.pendingStepTimer = null;
          applyBotMove();
        }, CHOICE_HIGHLIGHT_MS);
        return;
      }

      applyBotMove();
    }, delay);
  }

  private handleWorkerMessage(msg: BotWorkerResponse): void {
    if (msg.type === "loading") {
      if (msg.phase === "ready") {
        if (this.activeRequestId === null) {
          this.botStatus = { kind: "idle", label: "" };
        }
      } else {
        this.botStatus = {
          kind: "loading",
          code: msg.phase === "registry" ? "preparing" : "loading_model",
          label: msg.phase === "registry" ? "Preparing bot…" : "Loading model…",
        };
      }
      this.emit();
      return;
    }

    if (msg.type === "progress") {
      if (msg.requestId !== this.activeRequestId) return;
      const frac = msg.total > 0 ? msg.done / msg.total : 0;
      this.botStatus = {
        kind: "thinking",
        code: msg.phase === "belief" ? "belief" : "search",
        done: msg.done,
        total: msg.total,
        label:
          msg.phase === "belief"
            ? `Reading hand (${msg.done}/${msg.total})`
            : `Thinking (${msg.done}/${msg.total})`,
        progress: frac,
      };
      this.emit();
      return;
    }

    if (msg.type === "error") {
      if (msg.requestId !== undefined && msg.requestId !== this.activeRequestId) return;
      this.activeRequestId = null;
      this.botStatus = { kind: "idle", label: "" };
      this.errorMessage = msg.message;
      this.errorCode = "worker_error";
      this.emit();
      return;
    }

    if (msg.type === "result") {
      if (msg.requestId !== this.activeRequestId) return;
      this.activeRequestId = null;
      this.scheduleBotMoveCommit(msg.actionId, msg.thinkMs);
    }
  }

  getSnapshot(): ControllerSnapshot {
    const favor = this.state ? this.state.favor : [0, 0, 0, 0, 0, 0, 0];
    return {
      phase: this.phase,
      settings: this.settings,
      canResume: this.state !== null && this.savedPhase !== null,
      humanSeat: this.humanSeat,
      botSeat: this.botSeat,
      state: this.state,
      botStatus: this.botStatus,
      offerHighlight: this.offerHighlight,
      lastLog: this.lastLog,
      lastLogEvent: this.lastLogEvent,
      errorMessage: this.errorMessage,
      errorCode: this.errorCode,
      reveal: this.reveal,
      lastThinkMs: this.lastThinkMs,
      matchWinner: this.matchWinner,
      matchScores: computeScores(favor),
    };
  }

  private emit(): void {
    this.onChange(this.getSnapshot());
  }

  dispose(): void {
    this.cancelPendingSteps();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
