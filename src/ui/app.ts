import {
  ActionType,
  CARDS,
  type Card,
  encodeAction,
  NUM_GEISHAS,
} from "../core/constants";
import { CARD_BACK_URL, CARD_META, preloadCardArt, SPINACH_AVATAR_URL } from "./cardArt";
import { type ControllerSnapshot, GameController } from "./gameController";
import {
  formatLogEvent,
  getCardLabel,
  GITHUB_REPO_URL,
  HANAMIKOJI_BGG_URL,
  type Lang,
  loadLang,
  saveLang,
  STRINGS,
} from "./i18n";
import { renderRulesModal } from "./rulesModal";
import "./styles.css";
import {
  type BotStatus,
  DIFFICULTY_PRESETS,
  type DifficultyId,
  type SeatPreference,
} from "./types";

const TOKEN_DEFS = [
  { idx: 0, count: 1, type: ActionType.SECRET },
  { idx: 1, count: 2, type: ActionType.DISCARD },
  { idx: 2, count: 3, type: ActionType.GIFT },
  { idx: 3, count: 4, type: ActionType.COMPETITION },
] as const;

const appEl = document.getElementById("app")!;

// Transient UI state (never mutates game state directly).
let lang: Lang = loadLang();
let rulesOpen = false;
let selectedToken: ActionType | null = null;
let selectedCardIndices: number[] = [];
let compLeftIndices: number[] = [];
let compRightIndices: number[] = [];
let pendingGiftIdx: number | null = null;
let pendingCompSide: "L" | "R" | null = null;
let lastRenderedTurnKey = "";

function syncDocumentMeta(): void {
  const t = STRINGS[lang];
  document.documentElement.lang = t.htmlLang;
  document.title = t.pageTitle;
}

function toggleLang(): void {
  lang = lang === "en" ? "zh-TW" : "en";
  saveLang(lang);
  syncDocumentMeta();
  render(controller.getSnapshot());
}

function formatBotStatus(status: BotStatus): string {
  const t = STRINGS[lang];
  switch (status.code) {
    case "preparing":
      return t.botPreparing;
    case "loading_model":
      return t.botLoadingModel;
    case "choosing":
      return t.botChoosing;
    case "thinking":
      return t.botThinking;
    case "belief":
      return t.botReadingHand(status.done ?? 0, status.total ?? 0);
    case "search":
      return t.botThinkingProgress(status.done ?? 0, status.total ?? 0);
    default:
      return status.label;
  }
}

window.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && rulesOpen) {
    rulesOpen = false;
    render(controller.getSnapshot());
  }
});

syncDocumentMeta();

const controller = new GameController((snap) => render(snap));

function clearSelection(): void {
  selectedToken = null;
  selectedCardIndices = [];
  compLeftIndices = [];
  compRightIndices = [];
  pendingGiftIdx = null;
  pendingCompSide = null;
}

function clearPickedCards(): void {
  selectedCardIndices = [];
  compLeftIndices = [];
  compRightIndices = [];
}

function totalPickedCount(): number {
  return selectedToken === ActionType.COMPETITION
    ? compLeftIndices.length + compRightIndices.length
    : selectedCardIndices.length;
}

function tokenNeedCount(type: ActionType | null): number {
  if (type === ActionType.SECRET) return 1;
  if (type === ActionType.DISCARD) return 2;
  if (type === ActionType.GIFT) return 3;
  if (type === ActionType.COMPETITION) return 4;
  return 0;
}

function canonicalCompSplit(cards: readonly Card[]): string {
  const left = [cards[0], cards[1]].sort().join("");
  const right = [cards[2], cards[3]].sort().join("");
  return left <= right ? left + right : right + left;
}

function buildPendingActionId(hand: readonly Card[]): number | null {
  if (!selectedToken) return null;
  if (selectedToken === ActionType.COMPETITION) {
    if (compLeftIndices.length !== 2 || compRightIndices.length !== 2) return null;
    const cards = [
      hand[compLeftIndices[0]],
      hand[compLeftIndices[1]],
      hand[compRightIndices[0]],
      hand[compRightIndices[1]],
    ];
    return encodeAction(ActionType.COMPETITION, [canonicalCompSplit(cards)]);
  }
  const need = tokenNeedCount(selectedToken);
  if (selectedCardIndices.length !== need) return null;
  const picked = selectedCardIndices.map((idx) => hand[idx]);
  if (selectedToken === ActionType.SECRET) {
    return encodeAction(ActionType.SECRET, [picked[0]]);
  }
  if (selectedToken === ActionType.DISCARD) {
    return encodeAction(ActionType.DISCARD, [...picked].sort());
  }
  if (selectedToken === ActionType.GIFT) {
    return encodeAction(ActionType.GIFT, [...picked].sort());
  }
  return null;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setCardDims(img: HTMLImageElement): HTMLImageElement {
  img.width = 300;
  img.height = 450;
  img.decoding = "sync";
  return img;
}

function renderStashColumn(
  secret: Card | null,
  discards: readonly Card[] | null,
  reveal: boolean,
  cls: string,
  whoLabel: string
): HTMLElement {
  const t = STRINGS[lang];
  const wrap = el("div", `stash-col ${cls}`);
  if (secret !== null) {
    const slot = el("span", "stash-slot");
    slot.appendChild(el("span", "stash-label", t.stashSecretLabel));
    const img = el("img", reveal ? "stash-icon" : "stash-back");
    img.src = reveal ? CARD_META[secret].iconUrl : CARD_BACK_URL;
    img.alt = reveal
      ? `${whoLabel} ${t.secretLabel}: ${getCardLabel(lang, secret)}`
      : `${whoLabel} ${t.secretLabel}`;
    if (reveal) {
      img.style.setProperty("--lane-accent", CARD_META[secret].accent);
      img.style.setProperty("--lane-tint", CARD_META[secret].tint);
    }
    slot.appendChild(img);
    wrap.appendChild(slot);
  }
  if (discards !== null) {
    const slot = el("span", "stash-slot");
    slot.appendChild(el("span", "stash-label", t.stashDiscardLabel));
    const cards = el("span", "stash-cards");
    for (const c of discards) {
      const img = el("img", reveal ? "stash-icon" : "stash-back");
      img.src = reveal ? CARD_META[c].iconUrl : CARD_BACK_URL;
      img.alt = reveal ? getCardLabel(lang, c) : `${whoLabel} ${t.discardsLabel}`;
      if (reveal) {
        img.style.setProperty("--lane-accent", CARD_META[c].accent);
        img.style.setProperty("--lane-tint", CARD_META[c].tint);
      }
      cards.appendChild(img);
    }
    slot.appendChild(cards);
    wrap.appendChild(slot);
  }
  return wrap;
}

function renderTokenPills(
  used: readonly boolean[],
  interactive: boolean,
  handLen: number,
  compactGrid = false
): HTMLElement {
  const t = STRINGS[lang];
  const row = el("div", compactGrid ? "token-grid" : "token-row");
  for (const def of TOKEN_DEFS) {
    const name = t.tokenNames[def.type];
    const isUsed = used[def.idx];
    if (!interactive) {
      const pill = el("span", `token-pill${isUsed ? " used" : ""}`, name);
      row.appendChild(pill);
      continue;
    }
    const disabled = isUsed || handLen < def.count;
    const isSelected = selectedToken === def.type && !disabled;
    const label = compactGrid ? name : `${name} (${def.count})`;
    const btn = el(
      "button",
      `token-pill selectable${isUsed ? " used" : ""}${isSelected ? " selected" : ""}`,
      label
    );
    btn.title = t.tokenTitle(name, def.count);
    btn.type = "button";
    btn.disabled = disabled;
    btn.addEventListener("click", () => {
      const prevToken = selectedToken;
      selectedToken = def.type;
      if (def.type === ActionType.COMPETITION && prevToken !== ActionType.COMPETITION) {
        compLeftIndices = selectedCardIndices.slice(0, 2);
        compRightIndices = selectedCardIndices.slice(2, 4);
        selectedCardIndices = [];
      } else if (def.type !== ActionType.COMPETITION && prevToken === ActionType.COMPETITION) {
        const maxPick = tokenNeedCount(def.type);
        selectedCardIndices = [...compLeftIndices, ...compRightIndices].slice(0, maxPick);
        compLeftIndices = [];
        compRightIndices = [];
      } else {
        const maxPick = tokenNeedCount(def.type);
        if (selectedCardIndices.length > maxPick) {
          selectedCardIndices = selectedCardIndices.slice(0, maxPick);
        }
      }
      render(controller.getSnapshot());
    });
    row.appendChild(btn);
  }
  return row;
}

function createGithubLink(label: string): HTMLAnchorElement {
  const link = el("a", "icon-btn square github-btn");
  link.href = GITHUB_REPO_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = label;
  link.setAttribute("aria-label", label);
  link.innerHTML =
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true">' +
    '<path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 ' +
    '0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53 ' +
    '.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 ' +
    '0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27 ' +
    '.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 ' +
    '0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 ' +
    '8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>';
  return link;
}

function renderSetup(snap: ControllerSnapshot): HTMLElement {
  const t = STRINGS[lang];
  const card = el("div", "setup-card");

  const topRow = el("div", "setup-top-row");
  const rulesBtn = el("button", "icon-btn", t.rulesBtn);
  rulesBtn.type = "button";
  rulesBtn.setAttribute("aria-label", t.rulesAria);
  rulesBtn.addEventListener("click", () => {
    rulesOpen = true;
    render(controller.getSnapshot());
  });
  const langBtn = el("button", "icon-btn", t.langToggleLabel);
  langBtn.type = "button";
  langBtn.setAttribute("aria-label", t.langToggleAria);
  langBtn.addEventListener("click", toggleLang);
  topRow.append(rulesBtn, langBtn);
  if (GITHUB_REPO_URL) {
    topRow.appendChild(createGithubLink(t.githubLink));
  }
  card.appendChild(topRow);

  const hero = el("div", "setup-hero");
  const emblem = el("div", "hero-emblem");
  const angles = [-174, -146, -118, -90, -62, -34, -6];
  CARDS.forEach((code, idx) => {
    const meta = CARD_META[code];
    const chip = el("span", "hero-item-chip");
    chip.style.setProperty("--angle", `${angles[idx]}deg`);
    chip.style.setProperty("--lane-accent", meta.accent);
    chip.style.setProperty("--lane-tint", meta.tint);
    const img = document.createElement("img");
    img.src = meta.iconUrl;
    img.alt = getCardLabel(lang, code);
    chip.appendChild(img);
    emblem.appendChild(chip);
  });
  const mascot = el("img", "spinach-avatar hero");
  mascot.src = SPINACH_AVATAR_URL;
  mascot.alt = lang === "zh-TW" ? "菠菜" : "Spinach";
  emblem.appendChild(mascot);
  hero.append(emblem, el("h1", undefined, t.appTitle), el("p", undefined, t.appSubtitle));
  card.appendChild(hero);

  // Seat selector
  const seatGroup = el("div", "field-group");
  seatGroup.appendChild(el("div", "field-label", t.turnOrder));
  const seatSeg = el("div", "segmented");
  const seatOpts: Array<{ id: SeatPreference; label: string }> = [
    { id: "first", label: t.seatFirst },
    { id: "second", label: t.seatSecond },
    { id: "random", label: t.seatRandom },
  ];
  for (const opt of seatOpts) {
    const b = el("button", `seg-btn${snap.settings.seat === opt.id ? " active" : ""}`, opt.label);
    b.type = "button";
    b.addEventListener("click", () => controller.updateSettings({ seat: opt.id }));
    seatSeg.appendChild(b);
  }
  seatGroup.appendChild(seatSeg);
  card.appendChild(seatGroup);

  // Opponent persona dropdown
  const diffGroup = el("div", "field-group");
  const diffLabel = el("label", "field-label", t.botDifficulty);
  diffLabel.htmlFor = "persona-select";
  const select = el("select", "persona-select");
  select.id = "persona-select";
  for (const preset of DIFFICULTY_PRESETS) {
    const pText = t.presets[preset.id];
    const opt = el("option", undefined, pText.label);
    opt.value = preset.id;
    opt.selected = snap.settings.difficulty === preset.id;
    select.appendChild(opt);
  }
  select.addEventListener("change", () => {
    controller.updateSettings({ difficulty: select.value as DifficultyId });
  });
  const activeText = t.presets[snap.settings.difficulty];
  const desc = el("div", "persona-desc", activeText ? activeText.subtitle : "");
  diffGroup.append(diffLabel, select, desc);
  card.appendChild(diffGroup);

  if (snap.canResume) {
    const actions = el("div", "setup-actions");
    const newBtn = el("button", "btn-secondary", t.newMatch);
    newBtn.type = "button";
    newBtn.addEventListener("click", () => {
      clearSelection();
      controller.startMatch();
    });
    const resumeBtn = el("button", "btn-primary", t.resume);
    resumeBtn.type = "button";
    resumeBtn.addEventListener("click", () => {
      clearSelection();
      controller.resumeMatch();
    });
    actions.append(newBtn, resumeBtn);
    card.appendChild(actions);
  } else {
    const playBtn = el("button", "btn-primary", t.playMatch);
    playBtn.type = "button";
    playBtn.addEventListener("click", () => {
      clearSelection();
      controller.startMatch();
    });
    card.appendChild(playBtn);
  }

  const footer = el("footer", "setup-footer");
  const refLink = el("a", undefined, t.rules.referenceLink);
  refLink.href = HANAMIKOJI_BGG_URL;
  refLink.target = "_blank";
  refLink.rel = "noopener noreferrer";
  footer.append(
    document.createTextNode(t.rules.referencePrefix),
    refLink,
    document.createTextNode(t.rules.referenceSuffix)
  );
  card.appendChild(footer);

  return card;
}

function createTrayConfirmBtn(
  label: string,
  disabled: boolean,
  onClick?: () => void
): HTMLButtonElement {
  const btn = el("button", "btn-primary offer-confirm-btn", label);
  btn.type = "button";
  btn.disabled = disabled;
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

function appendTrayMain(
  tray: HTMLElement,
  content: HTMLElement | null,
  confirmBtn: HTMLButtonElement
): void {
  const main = el("div", "tray-main");
  const body = el("div", "tray-content");
  if (content) body.appendChild(content);
  main.append(body, confirmBtn);
  tray.appendChild(main);
}

function renderActionPreviewSlots(selectedToken: ActionType, hand: readonly Card[]): HTMLElement {
  const t = STRINGS[lang];
  if (selectedToken === ActionType.COMPETITION) {
    const wrap = el("div", "action-preview-wrap");
    const preview = el("div", "comp-build-row");
    for (const pile of [
      { cls: "left", short: "L", list: compLeftIndices },
      { cls: "right", short: "R", list: compRightIndices },
    ]) {
      const box = el("div", `comp-build-pile ${pile.cls}`);
      const slots = el("div", "comp-build-slots");
      for (let k = 0; k < 2; k++) {
        if (k < pile.list.length) {
          const card = hand[pile.list[k]];
          const slotBtn = el("button", "comp-slot filled");
          slotBtn.type = "button";
          slotBtn.title = t.removeCardTitle(getCardLabel(lang, card));
          const img = setCardDims(document.createElement("img"));
          img.src = CARD_META[card].imageUrl;
          img.alt = `${getCardLabel(lang, card)} (${CARD_META[card].points})`;
          slotBtn.appendChild(img);
          slotBtn.addEventListener("click", () => {
            pile.list.splice(k, 1);
            render(controller.getSnapshot());
          });
          slots.appendChild(slotBtn);
        } else {
          slots.appendChild(el("div", "comp-slot empty", pile.short));
        }
      }
      box.appendChild(slots);
      preview.appendChild(box);
    }
    wrap.append(preview, el("div", "tray-sub tray-hint", t.compBuildHint));
    return wrap;
  }

  const need = tokenNeedCount(selectedToken);
  const row = el("div", "action-build-row");
  for (let k = 0; k < need; k++) {
    if (k < selectedCardIndices.length) {
      const card = hand[selectedCardIndices[k]];
      const slotBtn = el("button", "action-slot filled");
      slotBtn.type = "button";
      slotBtn.title = t.removeCardTitle(getCardLabel(lang, card));
      const img = setCardDims(document.createElement("img"));
      img.src = CARD_META[card].imageUrl;
      img.alt = `${getCardLabel(lang, card)} (${CARD_META[card].points})`;
      slotBtn.appendChild(img);
      slotBtn.addEventListener("click", () => {
        selectedCardIndices.splice(k, 1);
        render(controller.getSnapshot());
      });
      row.appendChild(slotBtn);
    } else {
      row.appendChild(el("div", "action-slot empty"));
    }
  }
  return row;
}

function renderActionTray(snap: ControllerSnapshot): HTMLElement {
  const t = STRINGS[lang];
  const state = snap.state!;
  const isHumanTurn = snap.phase === "playing" && state.currentPlayer() === snap.humanSeat;
  const tray = el("section", `action-tray${isHumanTurn ? " your-turn" : ""}`);

  if (snap.errorMessage) {
    const msg =
      snap.errorCode === "illegal_move"
        ? t.illegalMove
        : snap.errorCode === "worker_error"
          ? t.workerError(snap.errorMessage)
          : snap.errorMessage;
    tray.appendChild(el("div", "error-banner", msg));
  }

  if (snap.offerHighlight?.kind === "gift") {
    const { by, cards, chosenIdx } = snap.offerHighlight;
    const pickedCls = by === "human" ? " you-picked" : " bot-picked";
    const title = el("div", "tray-title");
    title.appendChild(el("span", undefined, by === "human" ? t.youChoseGift : t.botChoseGift));
    tray.appendChild(title);

    const row = el("div", "gift-row");
    cards.forEach((face, idx) => {
      const box = el("div", `offer-card-static${idx === chosenIdx ? pickedCls : ""}`);
      const img = setCardDims(document.createElement("img"));
      img.src = CARD_META[face].imageUrl;
      img.alt = `${getCardLabel(lang, face)} (${CARD_META[face].points})`;
      box.appendChild(img);
      row.appendChild(box);
    });
    appendTrayMain(tray, row, createTrayConfirmBtn(t.choose, true));
    return tray;
  }

  if (snap.offerHighlight?.kind === "competition") {
    const { by, piles, chosenSide } = snap.offerHighlight;
    const pickedCls = by === "human" ? " you-picked" : " bot-picked";
    const title = el("div", "tray-title");
    title.appendChild(el("span", undefined, by === "human" ? t.youChosePair : t.botChosePair));
    tray.appendChild(title);

    const row = el("div", "comp-respond-row");
    const opts: Array<{ side: "L" | "R"; cls: "left" | "right"; cards: Card[] }> = [
      { side: "L", cls: "left", cards: piles[0] },
      { side: "R", cls: "right", cards: piles[1] },
    ];
    for (const opt of opts) {
      const box = el(
        "div",
        `pile-btn pile-static ${opt.cls}${chosenSide === opt.side ? pickedCls : ""}`
      );
      const cardsWrap = el("div", "pile-cards");
      for (const c of opt.cards) {
        const img = setCardDims(document.createElement("img"));
        img.src = CARD_META[c].imageUrl;
        img.alt = `${getCardLabel(lang, c)} (${CARD_META[c].points})`;
        cardsWrap.appendChild(img);
      }
      box.appendChild(cardsWrap);
      row.appendChild(box);
    }
    appendTrayMain(tray, row, createTrayConfirmBtn(t.choose, true));
    return tray;
  }

  if (!isHumanTurn) {
    const statusLabel = formatBotStatus(snap.botStatus);
    if (state.currentPlayer() === snap.botSeat && state.giftChoices !== null) {
      const title = el("div", "tray-title");
      const left = el("span", "bot-turn-title");
      left.appendChild(el("span", undefined, t.botChoosingGift));
      if (snap.botStatus.kind !== "idle") {
        const chip = el("span", `status-chip${snap.botStatus.kind === "loading" ? " loading" : ""}`);
        chip.append(el("span", "status-dot"), document.createTextNode(statusLabel));
        left.appendChild(chip);
      }
      title.appendChild(left);
      tray.appendChild(title);

      const row = el("div", "gift-row");
      for (const face of state.giftChoices) {
        const box = el("div", "offer-card-static");
        const img = setCardDims(document.createElement("img"));
        img.src = CARD_META[face].imageUrl;
        img.alt = `${getCardLabel(lang, face)} (${CARD_META[face].points})`;
        box.appendChild(img);
        row.appendChild(box);
      }
      appendTrayMain(tray, row, createTrayConfirmBtn(t.choose, true));
      return tray;
    }

    if (state.currentPlayer() === snap.botSeat && state.competitionChoices !== null) {
      const title = el("div", "tray-title");
      const left = el("span", "bot-turn-title");
      left.appendChild(el("span", undefined, t.botChoosingPair));
      if (snap.botStatus.kind !== "idle") {
        const chip = el("span", `status-chip${snap.botStatus.kind === "loading" ? " loading" : ""}`);
        chip.append(el("span", "status-dot"), document.createTextNode(statusLabel));
        left.appendChild(chip);
      }
      title.appendChild(left);
      tray.appendChild(title);

      const row = el("div", "comp-respond-row");
      const opts: Array<{ cls: "left" | "right"; cards: Card[] }> = [
        { cls: "left", cards: state.competitionChoices[0] },
        { cls: "right", cards: state.competitionChoices[1] },
      ];
      for (const opt of opts) {
        const box = el("div", `pile-btn pile-static ${opt.cls}`);
        const cardsWrap = el("div", "pile-cards");
        for (const c of opt.cards) {
          const img = setCardDims(document.createElement("img"));
          img.src = CARD_META[c].imageUrl;
          img.alt = `${getCardLabel(lang, c)} (${CARD_META[c].points})`;
          cardsWrap.appendChild(img);
        }
        box.appendChild(cardsWrap);
        row.appendChild(box);
      }
      appendTrayMain(tray, row, createTrayConfirmBtn(t.choose, true));
      return tray;
    }

    const title = el("div", "tray-title");
    const left = el("span", "bot-turn-title");
    const isDrawingPause = state.isChanceNode();
    const isRoundEndPause = state.currentPlayer() !== snap.botSeat && !isDrawingPause;
    const heading =
      snap.botStatus.kind === "loading"
        ? statusLabel
        : isDrawingPause
          ? t.drawing
          : isRoundEndPause
            ? t.roundComplete
            : t.botsTurn;
    left.appendChild(el("span", undefined, heading));
    if (snap.botStatus.kind !== "idle") {
      const chip = el("span", `status-chip${snap.botStatus.kind === "loading" ? " loading" : ""}`);
      chip.append(el("span", "status-dot"), document.createTextNode(statusLabel));
      left.appendChild(chip);
    }
    title.appendChild(left);
    const sub =
      isDrawingPause || isRoundEndPause
        ? ""
        : snap.lastThinkMs !== null && snap.botStatus.kind === "idle"
          ? t.lastMoveMs(Math.round(snap.lastThinkMs))
          : snap.botStatus.kind === "idle"
            ? t.waiting
            : "";
    if (sub) title.appendChild(el("span", "tray-sub", sub));
    tray.appendChild(title);
    appendTrayMain(tray, null, createTrayConfirmBtn(t.play, true));
    return tray;
  }

  // Responding to Bot's Gift: 3 cards in a row, tap one to select, then confirm.
  if (state.giftChoices !== null) {
    const validIdx =
      pendingGiftIdx !== null && pendingGiftIdx < state.giftChoices.length ? pendingGiftIdx : null;
    const title = el("div", "tray-title");
    title.append(el("span", undefined, t.chooseGift), el("span", "tray-sub", t.botKeepsTwo));
    tray.appendChild(title);

    const choices = el("div", "offer-choices gift");
    state.giftChoices.forEach((face, idx) => {
      const isSelected = validIdx === idx;
      const btn = el("button", `offer-card-btn${isSelected ? " you-picked" : ""}`);
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(isSelected));
      btn.setAttribute("aria-label", t.takeCardAria(getCardLabel(lang, face), CARD_META[face].points));
      const img = setCardDims(document.createElement("img"));
      img.src = CARD_META[face].imageUrl;
      img.alt = `${getCardLabel(lang, face)} (${CARD_META[face].points})`;
      btn.appendChild(img);
      btn.addEventListener("click", () => {
        pendingGiftIdx = isSelected ? null : idx;
        render(controller.getSnapshot());
      });
      choices.appendChild(btn);
    });
    const confirmBtn = createTrayConfirmBtn(t.choose, validIdx === null, () => {
      if (validIdx === null) return;
      const aid = encodeAction(ActionType.RESPOND_GIFT, [state.giftChoices![validIdx]]);
      clearSelection();
      controller.applyHumanAction(aid, validIdx);
    });
    appendTrayMain(tray, choices, confirmBtn);
    return tray;
  }

  // Responding to Bot's Competition: 2 piles in a row, tap one to select, then confirm.
  if (state.competitionChoices !== null) {
    const title = el("div", "tray-title");
    title.append(el("span", undefined, t.choosePair), el("span", "tray-sub", t.botGetsOtherPair));
    tray.appendChild(title);

    const choices = el("div", "offer-choices comp");
    const [left, right] = state.competitionChoices;
    const opts: Array<{ side: "L" | "R"; cls: "left" | "right"; cards: Card[] }> = [
      { side: "L", cls: "left", cards: left },
      { side: "R", cls: "right", cards: right },
    ];
    for (const opt of opts) {
      const isSelected = pendingCompSide === opt.side;
      const btn = el("button", `pile-btn ${opt.cls}${isSelected ? " you-picked" : ""}`);
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(isSelected));
      btn.setAttribute(
        "aria-label",
        t.takePileAria(
          opt.side,
          opt.cards.map((c) => getCardLabel(lang, c)).join(lang === "zh-TW" ? "、" : " and ")
        )
      );
      const cardsWrap = el("div", "pile-cards");
      for (const c of opt.cards) {
        const img = setCardDims(document.createElement("img"));
        img.src = CARD_META[c].imageUrl;
        img.alt = `${getCardLabel(lang, c)} (${CARD_META[c].points})`;
        cardsWrap.appendChild(img);
      }
      btn.append(cardsWrap);
      btn.addEventListener("click", () => {
        pendingCompSide = isSelected ? null : opt.side;
        render(controller.getSnapshot());
      });
      choices.appendChild(btn);
    }
    const confirmBtn = createTrayConfirmBtn(t.choose, pendingCompSide === null, () => {
      if (pendingCompSide === null) return;
      const aid = encodeAction(ActionType.RESPOND_COMPETITION, [pendingCompSide]);
      clearSelection();
      controller.applyHumanAction(aid);
    });
    appendTrayMain(tray, choices, confirmBtn);
    return tray;
  }

  // Normal action-token selection (no default action)
  const hand = state.hands[snap.humanSeat];
  if (selectedToken === null) {
    const title = el("div", "tray-title");
    title.append(el("span", undefined, t.selectToken), el("span", "tray-sub", t.thenPickCards));
    tray.appendChild(title);
    appendTrayMain(tray, null, createTrayConfirmBtn(t.play, true));
    return tray;
  }

  const need = tokenNeedCount(selectedToken);
  const tName = t.tokenNames[selectedToken as ActionType.SECRET | ActionType.DISCARD | ActionType.GIFT | ActionType.COMPETITION];
  const title = el("div", "tray-title");
  title.append(
    el("span", undefined, t.pickCardsTitle(tName, need)),
    el("span", "tray-sub", t.pickedCount(totalPickedCount(), need))
  );
  tray.appendChild(title);

  const pendingActionId = buildPendingActionId(hand);
  const confirmBtn = createTrayConfirmBtn(t.play, pendingActionId === null, () => {
    if (pendingActionId === null) return;
    clearSelection();
    controller.applyHumanAction(pendingActionId);
  });
  appendTrayMain(tray, renderActionPreviewSlots(selectedToken, hand), confirmBtn);
  return tray;
}

function renderRevealTray(snap: ControllerSnapshot): HTMLElement {
  const t = STRINGS[lang];
  const rev = snap.reveal!;
  const isMatchOver = snap.phase === "match_over";
  const youPts = rev.points[snap.humanSeat];
  const botPts = rev.points[snap.botSeat];
  const youCtrl = rev.controlled[snap.humanSeat];
  const botCtrl = rev.controlled[snap.botSeat];
  const winCls =
    isMatchOver && rev.winner === snap.humanSeat
      ? " win-you"
      : isMatchOver && rev.winner === snap.botSeat
        ? " win-bot"
        : "";
  const tray = el("section", `action-tray${winCls}`);

  const title = el("div", "tray-title");
  if (isMatchOver) {
    const left = el("span", "bot-turn-title");
    if (rev.winner === null) {
      const mascot = el("img", "spinach-avatar draw-mascot");
      mascot.src = SPINACH_AVATAR_URL;
      mascot.alt = lang === "zh-TW" ? "菠菜" : "Spinach";
      left.appendChild(mascot);
    }
    const label =
      rev.winner === snap.humanSeat
        ? t.youWin
        : rev.winner === snap.botSeat
          ? t.botWins
          : t.draw;
    left.appendChild(el("span", undefined, label));
    title.appendChild(left);
  } else {
    title.appendChild(el("span", undefined, t.roundRevealTitle(rev.roundNumber + 1)));
  }
  tray.appendChild(title);

  const list = el("div", `reveal-inline${isMatchOver ? " match-over" : ""}`);
  for (const who of [
    {
      seat: snap.botSeat,
      cls: "bot",
      label: t.bot,
      pts: botPts,
      ctrl: botCtrl,
    },
    {
      seat: snap.humanSeat,
      cls: "you",
      label: t.you,
      pts: youPts,
      ctrl: youCtrl,
    },
  ]) {
    const isWinner = isMatchOver && rev.winner === who.seat;
    const row = el("div", `reveal-inline-row ${who.cls}${isWinner ? " winner" : ""}`);

    row.appendChild(el("span", `player-tag ${who.cls}`, who.label));
    const score = el("span", "reveal-inline-score");
    score.append(
      document.createTextNode(String(who.pts)),
      el("span", "reveal-inline-ctrl", `(${who.ctrl})`)
    );
    row.appendChild(score);

    const cardsWrap = el("span", "reveal-inline-cards");
    const secGroup = el("span", "reveal-inline-group");
    secGroup.appendChild(el("span", "stash-label", t.stashSecretLabel));
    const secCard = rev.secrets[who.seat];
    if (secCard) {
      const img = setCardDims(el("img", "reveal-inline-card"));
      img.src = CARD_META[secCard].imageUrl;
      img.alt = `${who.label} ${t.secretLabel}: ${getCardLabel(lang, secCard)}`;
      secGroup.appendChild(img);
    }
    cardsWrap.appendChild(secGroup);

    const discGroup = el("span", "reveal-inline-group");
    discGroup.appendChild(el("span", "stash-label", t.stashDiscardLabel));
    const thumbs = el("span", "thumb-group");
    for (const c of rev.discards[who.seat] ?? []) {
      const img = setCardDims(el("img", "reveal-inline-card"));
      img.src = CARD_META[c].imageUrl;
      img.alt = `${who.label} ${t.discardsLabel}: ${getCardLabel(lang, c)}`;
      thumbs.appendChild(img);
    }
    discGroup.appendChild(thumbs);
    cardsWrap.appendChild(discGroup);
    row.appendChild(cardsWrap);

    if (isMatchOver) {
      const slot = el("span", "reveal-inline-mascot-slot");
      if (isWinner) {
        const mascot = el("img", `spinach-avatar winner-mascot ${who.cls}`);
        mascot.src = SPINACH_AVATAR_URL;
        mascot.alt = lang === "zh-TW" ? "菠菜" : "Spinach";
        slot.appendChild(mascot);
      }
      row.appendChild(slot);
    }

    list.appendChild(row);
  }

  if (isMatchOver) {
    const actions = el("div", "reveal-actions");
    const homeBtn = el("button", "btn-secondary reveal-action-btn", t.home);
    homeBtn.type = "button";
    homeBtn.addEventListener("click", () => {
      clearSelection();
      controller.openSetup();
    });
    const rematchBtn = el("button", "btn-primary reveal-action-btn", t.rematch);
    rematchBtn.type = "button";
    rematchBtn.addEventListener("click", () => {
      clearSelection();
      controller.startMatch();
    });
    actions.append(homeBtn, rematchBtn);
    tray.append(list, actions);
  } else {
    const actions = el("div", "reveal-actions");
    const nextBtn = el("button", "btn-primary reveal-action-btn", t.nextRound);
    nextBtn.type = "button";
    nextBtn.addEventListener("click", () => {
      clearSelection();
      controller.startNextRound();
    });
    actions.appendChild(nextBtn);
    tray.append(list, actions);
  }
  return tray;
}

function render(snap: ControllerSnapshot): void {
  const t = STRINGS[lang];
  appEl.innerHTML = "";

  const appendRulesIfOpen = (): void => {
    if (rulesOpen) {
      appEl.appendChild(
        renderRulesModal(lang, () => {
          rulesOpen = false;
          render(controller.getSnapshot());
        })
      );
    }
  };

  if (snap.phase === "setup" || !snap.state) {
    lastRenderedTurnKey = "";
    appEl.appendChild(renderSetup(snap));
    appendRulesIfOpen();
    return;
  }

  const state = snap.state;
  const you = snap.humanSeat;
  const bot = snap.botSeat;
  const isRevealPhase =
    (snap.phase === "round_reveal" || snap.phase === "match_over") && snap.reveal !== null;
  const boardFavor = isRevealPhase ? snap.reveal!.favorAfter : state.favor;
  const boardInfluences = isRevealPhase ? snap.reveal!.influencesAfter : state.influences;
  const boardRoundNumber = isRevealPhase ? snap.reveal!.roundNumber : state.roundNumber;
  const boardTokensUsed: [readonly boolean[], readonly boolean[]] = isRevealPhase
    ? [
        [true, true, true, true],
        [true, true, true, true],
      ]
    : [state.tokensUsed[0], state.tokensUsed[1]];
  const boardSecrets = isRevealPhase ? snap.reveal!.secrets : state.secrets;
  const boardDiscards = isRevealPhase ? snap.reveal!.discards : state.discards;
  const isHumanTurn = snap.phase === "playing" && state.currentPlayer() === you;
  const isNormalActionTurn =
    isHumanTurn && state.giftChoices === null && state.competitionChoices === null;

  const turnKey = `${state.roundNumber}:${state.actionCtr}:${state.currentPlayer()}`;
  if (turnKey !== lastRenderedTurnKey) {
    lastRenderedTurnKey = turnKey;
    clearSelection();
  }

  const shell = el("div", "game-shell");

  // Top bar
  const topBar = el("header", "top-bar");
  topBar.appendChild(el("div", "round-badge", t.roundLabel(boardRoundNumber + 1)));
  const scoreRow = el("div", "score-row");
  const youPill = el("span", "score-pill you");
  youPill.append(
    document.createTextNode(`${t.you} ${snap.matchScores.points[you]}`),
    el("span", "score-sub", `(${snap.matchScores.controlled[you]})`)
  );
  const botPill = el("span", "score-pill bot");
  botPill.append(
    document.createTextNode(`${t.bot} ${snap.matchScores.points[bot]}`),
    el("span", "score-sub", `(${snap.matchScores.controlled[bot]})`)
  );
  scoreRow.append(youPill, botPill);
  topBar.appendChild(scoreRow);

  const topActions = el("div", "top-bar-actions");
  if (GITHUB_REPO_URL) {
    topActions.appendChild(createGithubLink(t.githubLink));
  }
  const langBtn = el("button", "icon-btn", t.langToggleLabel);
  langBtn.type = "button";
  langBtn.title = t.langToggleAria;
  langBtn.setAttribute("aria-label", t.langToggleAria);
  langBtn.addEventListener("click", toggleLang);
  const rulesBtn = el("button", "icon-btn square", "?");
  rulesBtn.type = "button";
  rulesBtn.title = t.rulesAria;
  rulesBtn.setAttribute("aria-label", t.rulesAria);
  rulesBtn.addEventListener("click", () => {
    rulesOpen = true;
    render(controller.getSnapshot());
  });
  const menuBtn = el("button", "icon-btn", t.home);
  menuBtn.type = "button";
  menuBtn.addEventListener("click", () => {
    clearSelection();
    controller.openSetup();
  });
  topActions.append(langBtn, rulesBtn, menuBtn);
  topBar.appendChild(topActions);
  shell.appendChild(topBar);

  // Bot strip: single row [backs | S/D stash column | 2x2 tokens]
  const botStrip = el(
    "section",
    `bot-strip${snap.phase === "playing" && state.currentPlayer() === bot ? " active-turn" : ""}`
  );
  const botHandRow = el("div", "bot-hand-row");
  const backs = el("div", "bot-backs");
  const botMeta = el("div", "bot-meta");
  const personaText = t.presets[snap.settings.difficulty];
  const nameBadge = el("span", "bot-persona-badge", personaText.label);
  nameBadge.tabIndex = 0;
  nameBadge.setAttribute("data-tooltip", personaText.subtitle);
  nameBadge.setAttribute("aria-label", `${personaText.label}: ${personaText.subtitle}`);
  botMeta.appendChild(nameBadge);
  const botHandLen = state.hands[bot].length;
  if (!isRevealPhase) {
    botMeta.appendChild(el("span", "bot-hand-count", t.botHandCount(botHandLen)));
    backs.appendChild(botMeta);
    const img = el("img", "mini-back");
    img.src = CARD_BACK_URL;
    img.alt = t.botCardAlt;
    backs.appendChild(img);
  } else {
    backs.appendChild(botMeta);
  }
  botHandRow.appendChild(backs);
  botHandRow.appendChild(
    renderStashColumn(boardSecrets[bot], boardDiscards[bot], isRevealPhase, "bot-stash", t.bot)
  );
  const botTokens = renderTokenPills(boardTokensUsed[bot], false, 0, true);
  botTokens.classList.add("bot-tokens");
  botHandRow.appendChild(botTokens);
  botStrip.appendChild(botHandRow);
  shell.appendChild(botStrip);

  // Center 7-lane board
  const boardWrap = el("main", "board-wrap");
  const grid = el("div", "board-grid");
  for (let i = 0; i < NUM_GEISHAS; i++) {
    const code = CARDS[i];
    const meta = CARD_META[code];
    const itemLabel = getCardLabel(lang, code);
    const fav = boardFavor[i];
    const prevFav = isRevealPhase ? snap.reveal!.favorBefore[i] : fav;
    const favBot = (bot === 0 && fav === -1) || (bot === 1 && fav === 1);
    const favYou = (you === 0 && fav === -1) || (you === 1 && fav === 1);
    const prevFavBot = (bot === 0 && prevFav === -1) || (bot === 1 && prevFav === 1);
    const prevFavYou = (you === 0 && prevFav === -1) || (you === 1 && prevFav === 1);
    const favChanged = isRevealPhase && prevFav !== fav;
    const favFlipped = favChanged && (prevFavBot || prevFavYou);

    // During reveal, lane background/border show previous favor; solid dot shows next favor.
    const lane = el(
      "div",
      `lane${prevFavBot ? " favor-bot" : prevFavYou ? " favor-you" : ""}${favChanged ? " favor-changed" : ""}`
    );
    const botCnt = boardInfluences[bot][i];
    const youCnt = boardInfluences[you][i];

    lane.appendChild(el("div", `lane-count bot${botCnt > 0 ? " has" : ""}`, String(botCnt)));

    const cardBox = el("div", "lane-card-box");
    cardBox.style.setProperty("--lane-accent", meta.accent);
    cardBox.style.setProperty("--lane-tint", meta.tint);
    cardBox.title = `${itemLabel} (${t.ptsUnit(meta.points)})`;
    const img = document.createElement("img");
    img.src = meta.iconUrl;
    img.alt = `${itemLabel} (${meta.points})`;
    cardBox.appendChild(img);
    cardBox.appendChild(el("span", "lane-points", String(meta.points)));
    if (favFlipped) {
      const ghost = el("span", `favor-dot ghost ${prevFavBot ? "bot" : "you"}`);
      ghost.setAttribute("aria-hidden", "true");
      cardBox.appendChild(ghost);
    }
    if (favBot) {
      const dot = el("span", "favor-dot bot");
      dot.setAttribute("aria-label", t.botFavorAria);
      cardBox.appendChild(dot);
    } else if (favYou) {
      const dot = el("span", "favor-dot you");
      dot.setAttribute("aria-label", t.youFavorAria);
      cardBox.appendChild(dot);
    }
    lane.appendChild(cardBox);

    lane.appendChild(el("div", `lane-count you${youCnt > 0 ? " has" : ""}`, String(youCnt)));
    grid.appendChild(lane);
  }
  boardWrap.appendChild(grid);
  shell.appendChild(boardWrap);

  // Last move ticker
  const logText = snap.lastLogEvent ? formatLogEvent(lang, snap.lastLogEvent) : snap.lastLog;
  shell.appendChild(
    el(
      "div",
      isRevealPhase ? "board-note" : "last-log",
      isRevealPhase ? t.finalBoardNote(boardRoundNumber + 1) : logText
    )
  );

  // Context-sensitive action tray (also hosts inline round reveal / match over)
  shell.appendChild(isRevealPhase ? renderRevealTray(snap) : renderActionTray(snap));

  // Player bottom dock: [Overlapping Hand | S/D Stash Column | 2x2 Tokens + Clear/Play]
  const dock = el("section", `player-dock${isHumanTurn ? " active-turn" : ""}`);
  const hand = isRevealPhase ? [] : state.hands[you];
  const yourStash = renderStashColumn(
    boardSecrets[you],
    boardDiscards[you],
    true,
    "dock-stash",
    t.you
  );

  const dockBody = el("div", "dock-body");

  // Hand cards (keep stable sorted display for readability)
  const displayOrder = hand
    .map((card, origIdx) => ({ card, origIdx }))
    .sort((a, b) => a.card.localeCompare(b.card));

  const handRow = el("div", "hand-row");
  const need = tokenNeedCount(selectedToken);
  const canPickCards = isNormalActionTurn && selectedToken !== null;
  for (const item of displayOrder) {
    const isComp = selectedToken === ActionType.COMPETITION;
    const inLeft = isComp && compLeftIndices.includes(item.origIdx);
    const inRight = isComp && compRightIndices.includes(item.origIdx);
    const isSel = isComp ? inLeft || inRight : selectedCardIndices.includes(item.origIdx);
    const pileCls = inLeft ? " left-pile" : inRight ? " right-pile" : "";
    const btn = el("button", `hand-card${isSel ? ` selected${pileCls}` : ""}`);
    btn.type = "button";
    btn.disabled = !canPickCards;
    const img = setCardDims(document.createElement("img"));
    img.src = CARD_META[item.card].imageUrl;
    img.alt = `${getCardLabel(lang, item.card)} (${CARD_META[item.card].points})`;
    btn.appendChild(img);
    if (isSel) {
      const badge = inLeft ? "L" : inRight ? "R" : "✓";
      btn.appendChild(el("span", `hand-card-check${pileCls}`, badge));
    }
    btn.addEventListener("click", () => {
      if (!canPickCards || !selectedToken) return;
      if (isComp) {
        const lPos = compLeftIndices.indexOf(item.origIdx);
        const rPos = compRightIndices.indexOf(item.origIdx);
        if (lPos >= 0) {
          compLeftIndices.splice(lPos, 1);
        } else if (rPos >= 0) {
          compRightIndices.splice(rPos, 1);
        } else if (compLeftIndices.length < 2) {
          compLeftIndices.push(item.origIdx);
        } else if (compRightIndices.length < 2) {
          compRightIndices.push(item.origIdx);
        }
      } else {
        const pos = selectedCardIndices.indexOf(item.origIdx);
        if (pos >= 0) {
          selectedCardIndices.splice(pos, 1);
        } else if (selectedCardIndices.length < need) {
          selectedCardIndices.push(item.origIdx);
        } else if (need === 1) {
          selectedCardIndices = [item.origIdx];
        }
      }
      render(controller.getSnapshot());
    });
    const slot = el("div", "hand-slot");
    slot.appendChild(btn);
    handRow.appendChild(slot);
  }
  dockBody.appendChild(handRow);
  dockBody.appendChild(yourStash);

  // Right-hand compact controls: 2x2 action tokens + full-width Clear button
  const controls = el("div", "dock-controls");
  const tokenGrid = renderTokenPills(boardTokensUsed[you], isNormalActionTurn, hand.length, true);
  if (isNormalActionTurn && selectedToken === null) {
    tokenGrid.classList.add("needs-token");
  }
  controls.appendChild(tokenGrid);

  const isRespondTurn =
    isHumanTurn && (state.giftChoices !== null || state.competitionChoices !== null);
  const canClear =
    (isNormalActionTurn && totalPickedCount() > 0) ||
    (isRespondTurn && (pendingGiftIdx !== null || pendingCompSide !== null));
  const clearBtn = el("button", "btn-secondary dock-clear-btn", t.clear);
  clearBtn.type = "button";
  clearBtn.disabled = !canClear;
  clearBtn.addEventListener("click", () => {
    clearPickedCards();
    pendingGiftIdx = null;
    pendingCompSide = null;
    render(controller.getSnapshot());
  });
  controls.appendChild(clearBtn);
  dockBody.appendChild(controls);

  dock.appendChild(dockBody);
  shell.appendChild(dock);
  appEl.appendChild(shell);

  appendRulesIfOpen();
}

// Initial render + preload card artwork and warm up the bot model quietly in the Web Worker.
preloadCardArt();
render(controller.getSnapshot());
controller.preload();
