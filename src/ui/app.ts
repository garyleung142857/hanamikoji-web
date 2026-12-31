import {
  ActionType,
  CARDS,
  type Card,
  encodeAction,
  NUM_GEISHAS,
} from "../core/constants";
import { CARD_BACK_URL, CARD_META } from "./cardArt";
import { type ControllerSnapshot, GameController } from "./gameController";
import "./styles.css";
import {
  DIFFICULTY_PRESETS,
  type DifficultyId,
  type SeatPreference,
} from "./types";

const TOKEN_LABELS = [
  { idx: 0, name: "Secret", count: 1, type: ActionType.SECRET },
  { idx: 1, name: "Discard", count: 2, type: ActionType.DISCARD },
  { idx: 2, name: "Gift", count: 3, type: ActionType.GIFT },
  { idx: 3, name: "Comp", count: 4, type: ActionType.COMPETITION },
] as const;

const appEl = document.getElementById("app")!;

// Transient UI selection state (never mutates game state directly).
let selectedToken: ActionType | null = null;
let selectedCardIndices: number[] = [];
let compLeftIndices: number[] = [];
let compRightIndices: number[] = [];
let lastRenderedTurnKey = "";
let lastRenderedPhase = "";
let revealHidden = false;

const controller = new GameController((snap) => render(snap));

function clearSelection(): void {
  selectedToken = null;
  selectedCardIndices = [];
  compLeftIndices = [];
  compRightIndices = [];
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

function cardThumb(card: Card, large = false): HTMLImageElement {
  const img = el("img", large ? "card-thumb lg" : "card-thumb");
  img.src = CARD_META[card].imageUrl;
  img.alt = `${CARD_META[card].label} (${CARD_META[card].points})`;
  return img;
}

function renderStashColumn(
  secret: Card | null,
  discards: readonly Card[] | null,
  reveal: boolean,
  cls: string,
  whoLabel: string
): HTMLElement {
  const wrap = el("div", `stash-col ${cls}`);
  if (secret !== null) {
    const slot = el("span", "stash-slot");
    slot.appendChild(el("span", "stash-label", "S"));
    const img = el("img", reveal ? "stash-icon" : "stash-back");
    img.src = reveal ? CARD_META[secret].iconUrl : CARD_BACK_URL;
    img.alt = reveal ? `${whoLabel} secret: ${CARD_META[secret].label}` : `${whoLabel} secret`;
    if (reveal) {
      img.style.setProperty("--lane-accent", CARD_META[secret].accent);
      img.style.setProperty("--lane-tint", CARD_META[secret].tint);
    }
    slot.appendChild(img);
    wrap.appendChild(slot);
  }
  if (discards !== null) {
    const slot = el("span", "stash-slot");
    slot.appendChild(el("span", "stash-label", "D"));
    const cards = el("span", "stash-cards");
    for (const c of discards) {
      const img = el("img", reveal ? "stash-icon" : "stash-back");
      img.src = reveal ? CARD_META[c].iconUrl : CARD_BACK_URL;
      img.alt = reveal ? CARD_META[c].label : `${whoLabel} discard`;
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
  const row = el("div", compactGrid ? "token-grid" : "token-row");
  for (const t of TOKEN_LABELS) {
    const isUsed = used[t.idx];
    if (!interactive) {
      const pill = el("span", `token-pill${isUsed ? " used" : ""}`, t.name);
      row.appendChild(pill);
      continue;
    }
    const disabled = isUsed || handLen < t.count;
    const isSelected = selectedToken === t.type && !disabled;
    const label = compactGrid ? t.name : `${t.name} (${t.count})`;
    const btn = el(
      "button",
      `token-pill selectable${isUsed ? " used" : ""}${isSelected ? " selected" : ""}`,
      label
    );
    btn.title = `${t.name} (${t.count} card${t.count > 1 ? "s" : ""})`;
    btn.type = "button";
    btn.disabled = disabled;
    btn.addEventListener("click", () => {
      const prevToken = selectedToken;
      selectedToken = t.type;
      if (t.type === ActionType.COMPETITION && prevToken !== ActionType.COMPETITION) {
        compLeftIndices = selectedCardIndices.slice(0, 2);
        compRightIndices = selectedCardIndices.slice(2, 4);
        selectedCardIndices = [];
      } else if (t.type !== ActionType.COMPETITION && prevToken === ActionType.COMPETITION) {
        const maxPick = tokenNeedCount(t.type);
        selectedCardIndices = [...compLeftIndices, ...compRightIndices].slice(0, maxPick);
        compLeftIndices = [];
        compRightIndices = [];
      } else {
        const maxPick = tokenNeedCount(t.type);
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

function renderSetup(snap: ControllerSnapshot): HTMLElement {
  const card = el("div", "setup-card");

  const hero = el("div", "setup-hero");
  const fan = el("div", "hero-fan");
  for (const code of ["A", "G", "C"] as const) {
    const img = document.createElement("img");
    img.src = CARD_META[code].imageUrl;
    img.alt = CARD_META[code].label;
    fan.appendChild(img);
  }
  hero.append(fan, el("h1", undefined, "Hanamikoji"), el("p", undefined, "Play locally in your browser against the AI bot."));
  card.appendChild(hero);

  // Seat selector
  const seatGroup = el("div", "field-group");
  seatGroup.appendChild(el("div", "field-label", "Turn Order"));
  const seatSeg = el("div", "segmented");
  const seatOpts: Array<{ id: SeatPreference; label: string }> = [
    { id: "first", label: "Go First" },
    { id: "second", label: "Go Second" },
    { id: "random", label: "Random" },
  ];
  for (const opt of seatOpts) {
    const b = el("button", `seg-btn${snap.settings.seat === opt.id ? " active" : ""}`, opt.label);
    b.type = "button";
    b.addEventListener("click", () => controller.updateSettings({ seat: opt.id }));
    seatSeg.appendChild(b);
  }
  seatGroup.appendChild(seatSeg);
  card.appendChild(seatGroup);

  // Difficulty selector
  const diffGroup = el("div", "field-group");
  diffGroup.appendChild(el("div", "field-label", "Bot Difficulty"));
  const grid = el("div", "preset-grid");
  for (const preset of DIFFICULTY_PRESETS) {
    const b = el("button", `preset-btn${snap.settings.difficulty === preset.id ? " active" : ""}`);
    b.type = "button";
    b.append(el("strong", undefined, preset.label), el("span", undefined, preset.subtitle));
    b.addEventListener("click", () =>
      controller.updateSettings({ difficulty: preset.id as DifficultyId })
    );
    grid.appendChild(b);
  }
  diffGroup.appendChild(grid);
  card.appendChild(diffGroup);

  if (snap.canResume) {
    const actions = el("div", "setup-actions");
    const newBtn = el("button", "btn-secondary", "New Match");
    newBtn.type = "button";
    newBtn.addEventListener("click", () => {
      clearSelection();
      controller.startMatch();
    });
    const resumeBtn = el("button", "btn-primary", "Resume");
    resumeBtn.type = "button";
    resumeBtn.addEventListener("click", () => {
      clearSelection();
      controller.resumeMatch();
    });
    actions.append(newBtn, resumeBtn);
    card.appendChild(actions);
  } else {
    const playBtn = el("button", "btn-primary", "Play Match");
    playBtn.type = "button";
    playBtn.addEventListener("click", () => {
      clearSelection();
      controller.startMatch();
    });
    card.appendChild(playBtn);
  }

  return card;
}

function renderActionTray(snap: ControllerSnapshot): HTMLElement {
  const state = snap.state!;
  const isHumanTurn = snap.phase === "playing" && state.currentPlayer() === snap.humanSeat;
  const tray = el("section", `action-tray${isHumanTurn ? " your-turn" : ""}`);

  if (snap.errorMessage) {
    tray.appendChild(el("div", "error-banner", snap.errorMessage));
  }

  if (snap.offerHighlight?.kind === "gift") {
    const { by, cards, chosenIdx } = snap.offerHighlight;
    const pickedCls = by === "human" ? " you-picked" : " bot-picked";
    const title = el("div", "tray-title");
    title.appendChild(
      el("span", undefined, by === "human" ? "You chose 1 Gift card" : "Bot chose 1 Gift card")
    );
    tray.appendChild(title);

    const row = el("div", "gift-row");
    cards.forEach((face, idx) => {
      const box = el("div", `offer-card-static${idx === chosenIdx ? pickedCls : ""}`);
      const img = document.createElement("img");
      img.src = CARD_META[face].imageUrl;
      img.alt = `${CARD_META[face].label} (${CARD_META[face].points})`;
      box.appendChild(img);
      row.appendChild(box);
    });
    tray.appendChild(row);
    return tray;
  }

  if (snap.offerHighlight?.kind === "competition") {
    const { by, piles, chosenSide } = snap.offerHighlight;
    const pickedCls = by === "human" ? " you-picked" : " bot-picked";
    const title = el("div", "tray-title");
    title.appendChild(
      el("span", undefined, by === "human" ? "You chose 1 Pair" : "Bot chose 1 Pair")
    );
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
        const img = document.createElement("img");
        img.src = CARD_META[c].imageUrl;
        img.alt = `${CARD_META[c].label} (${CARD_META[c].points})`;
        cardsWrap.appendChild(img);
      }
      box.appendChild(cardsWrap);
      row.appendChild(box);
    }
    tray.appendChild(row);
    return tray;
  }

  if (!isHumanTurn) {
    if (state.currentPlayer() === snap.botSeat && state.giftChoices !== null) {
      const title = el("div", "tray-title");
      const left = el("span", "bot-turn-title");
      left.appendChild(el("span", undefined, "Bot choosing 1 Gift card"));
      if (snap.botStatus.kind !== "idle") {
        const chip = el("span", `status-chip${snap.botStatus.kind === "loading" ? " loading" : ""}`);
        chip.append(el("span", "status-dot"), document.createTextNode(snap.botStatus.label));
        left.appendChild(chip);
      }
      title.appendChild(left);
      tray.appendChild(title);

      const row = el("div", "gift-row");
      for (const face of state.giftChoices) {
        const box = el("div", "offer-card-static");
        const img = document.createElement("img");
        img.src = CARD_META[face].imageUrl;
        img.alt = `${CARD_META[face].label} (${CARD_META[face].points})`;
        box.appendChild(img);
        row.appendChild(box);
      }
      tray.appendChild(row);
      return tray;
    }

    if (state.currentPlayer() === snap.botSeat && state.competitionChoices !== null) {
      const title = el("div", "tray-title");
      const left = el("span", "bot-turn-title");
      left.appendChild(el("span", undefined, "Bot choosing 1 Pair"));
      if (snap.botStatus.kind !== "idle") {
        const chip = el("span", `status-chip${snap.botStatus.kind === "loading" ? " loading" : ""}`);
        chip.append(el("span", "status-dot"), document.createTextNode(snap.botStatus.label));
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
          const img = document.createElement("img");
          img.src = CARD_META[c].imageUrl;
          img.alt = `${CARD_META[c].label} (${CARD_META[c].points})`;
          cardsWrap.appendChild(img);
        }
        box.appendChild(cardsWrap);
        row.appendChild(box);
      }
      tray.appendChild(row);
      return tray;
    }

    const title = el("div", "tray-title");
    const left = el("span", "bot-turn-title");
    const isDrawingPause = state.isChanceNode();
    const isRoundEndPause = state.currentPlayer() !== snap.botSeat && !isDrawingPause;
    const heading =
      snap.botStatus.kind === "loading"
        ? snap.botStatus.label
        : isDrawingPause
          ? "Drawing…"
          : isRoundEndPause
            ? "Round Complete"
            : "Bot’s Turn";
    left.appendChild(el("span", undefined, heading));
    if (snap.botStatus.kind !== "idle") {
      const chip = el("span", `status-chip${snap.botStatus.kind === "loading" ? " loading" : ""}`);
      chip.append(el("span", "status-dot"), document.createTextNode(snap.botStatus.label));
      left.appendChild(chip);
    }
    title.appendChild(left);
    const sub =
      isDrawingPause || isRoundEndPause
        ? ""
        : snap.lastThinkMs !== null && snap.botStatus.kind === "idle"
          ? `Last move: ${Math.round(snap.lastThinkMs)} ms`
          : snap.botStatus.kind === "idle"
            ? "Waiting…"
            : "";
    if (sub) title.appendChild(el("span", "tray-sub", sub));
    tray.appendChild(title);
    return tray;
  }

  // Responding to Bot's Gift: 3 cards in a row, tap one to take it.
  if (state.giftChoices !== null) {
    const title = el("div", "tray-title");
    title.append(
      el("span", undefined, "Choose 1 Gift card"),
      el("span", "tray-sub", "Bot keeps the other 2")
    );
    tray.appendChild(title);

    const row = el("div", "gift-row");
    state.giftChoices.forEach((face, idx) => {
      const aid = encodeAction(ActionType.RESPOND_GIFT, [face]);
      const btn = el("button", "offer-card-btn");
      btn.type = "button";
      btn.setAttribute("aria-label", `Take ${CARD_META[face].label} (${CARD_META[face].points})`);
      const img = document.createElement("img");
      img.src = CARD_META[face].imageUrl;
      img.alt = `${CARD_META[face].label} (${CARD_META[face].points})`;
      btn.appendChild(img);
      btn.addEventListener("click", () => {
        clearSelection();
        controller.applyHumanAction(aid, idx);
      });
      row.appendChild(btn);
    });
    tray.appendChild(row);
    return tray;
  }

  // Responding to Bot's Competition: 4 cards in a row grouped as Left | Right piles.
  if (state.competitionChoices !== null) {
    const title = el("div", "tray-title");
    title.append(
      el("span", undefined, "Choose 1 Pair"),
      el("span", "tray-sub", "Bot gets the other pair")
    );
    tray.appendChild(title);

    const row = el("div", "comp-respond-row");
    const [left, right] = state.competitionChoices;
    const opts: Array<{ side: "L" | "R"; cls: "left" | "right"; label: string; cards: Card[] }> = [
      { side: "L", cls: "left", label: "Left", cards: left },
      { side: "R", cls: "right", label: "Right", cards: right },
    ];
    for (const opt of opts) {
      const aid = encodeAction(ActionType.RESPOND_COMPETITION, [opt.side]);
      const btn = el("button", `pile-btn ${opt.cls}`);
      btn.type = "button";
      btn.setAttribute(
        "aria-label",
        `Take ${opt.label}: ${opt.cards.map((c) => CARD_META[c].label).join(" and ")}`
      );
      const cardsWrap = el("div", "pile-cards");
      for (const c of opt.cards) {
        const img = document.createElement("img");
        img.src = CARD_META[c].imageUrl;
        img.alt = `${CARD_META[c].label} (${CARD_META[c].points})`;
        cardsWrap.appendChild(img);
      }
      btn.append(cardsWrap);
      btn.addEventListener("click", () => {
        clearSelection();
        controller.applyHumanAction(aid);
      });
      row.appendChild(btn);
    }
    tray.appendChild(row);
    return tray;
  }

  // Normal action-token selection (no default action)
  const hand = state.hands[snap.humanSeat];
  if (selectedToken === null) {
    const title = el("div", "tray-title");
    title.append(
      el("span", undefined, "Select an action token"),
      el("span", "tray-sub", "Then pick cards below")
    );
    tray.appendChild(title);
    return tray;
  }

  const need = tokenNeedCount(selectedToken);
  const tInfo = TOKEN_LABELS.find((t) => t.type === selectedToken)!;
  const title = el("div", "tray-title");
  title.append(
    el("span", undefined, `${tInfo.name}: pick ${need} card${need > 1 ? "s" : ""}`),
    el("span", "tray-sub", `${totalPickedCount()}/${need} picked`)
  );
  tray.appendChild(title);

  if (selectedToken === ActionType.COMPETITION) {
    const preview = el("div", "comp-build-row");
    for (const pile of [
      { label: "Left pile", cls: "left", short: "L", list: compLeftIndices },
      { label: "Right pile", cls: "right", short: "R", list: compRightIndices },
    ]) {
      const box = el("div", `comp-build-pile ${pile.cls}`);
      const slots = el("div", "comp-build-slots");
      for (let k = 0; k < 2; k++) {
        if (k < pile.list.length) {
          const card = hand[pile.list[k]];
          const slotBtn = el("button", "comp-slot filled");
          slotBtn.type = "button";
          slotBtn.title = `Remove ${CARD_META[card].label}`;
          const img = document.createElement("img");
          img.src = CARD_META[card].imageUrl;
          img.alt = `${CARD_META[card].label} (${CARD_META[card].points})`;
          slotBtn.appendChild(img);
          slotBtn.addEventListener("click", () => {
            pile.list.splice(k, 1);
            render(controller.getSnapshot());
          });
          slots.appendChild(slotBtn);
        } else {
          const empty = el("div", "comp-slot empty", pile.short);
          slots.appendChild(empty);
        }
      }
      box.append(slots);
      preview.appendChild(box);
    }
    tray.appendChild(preview);
    tray.appendChild(
      el("div", "tray-sub", "Fills Left pile, then Right pile. Tap any card to unselect.")
    );
  }

  return tray;
}

function renderRevealModal(snap: ControllerSnapshot): HTMLElement | null {
  if (snap.phase !== "round_reveal" && snap.phase !== "match_over") return null;
  const rev = snap.reveal;
  if (!rev) return null;

  if (revealHidden) {
    const bar = el("div", "modal-peek-bar");
    const showBtn = el("button", "btn-secondary", "Show Results");
    showBtn.type = "button";
    showBtn.addEventListener("click", () => {
      revealHidden = false;
      render(controller.getSnapshot());
    });
    bar.appendChild(showBtn);

    if (snap.phase === "match_over") {
      const rematchBtn = el("button", "btn-primary", "Rematch");
      rematchBtn.type = "button";
      rematchBtn.addEventListener("click", () => {
        clearSelection();
        controller.startMatch();
      });
      bar.appendChild(rematchBtn);
    } else {
      const nextBtn = el("button", "btn-primary", "Next Round");
      nextBtn.type = "button";
      nextBtn.addEventListener("click", () => {
        clearSelection();
        controller.startNextRound();
      });
      bar.appendChild(nextBtn);
    }
    return bar;
  }

  const backdrop = el("div", "modal-backdrop");
  const card = el("div", "modal-card");

  const youPts = rev.points[snap.humanSeat];
  const botPts = rev.points[snap.botSeat];
  const youCtrl = rev.controlled[snap.humanSeat];
  const botCtrl = rev.controlled[snap.botSeat];

  if (snap.phase === "match_over") {
    const title =
      rev.winner === snap.humanSeat
        ? "You Win!"
        : rev.winner === snap.botSeat
          ? "Bot Wins"
          : "Draw";
    card.appendChild(el("h2", undefined, title));
    const reason =
      youPts >= 11 || botPts >= 11
        ? `Final score: ${youPts} pts – ${botPts} pts`
        : `Items won: ${youCtrl} – ${botCtrl} (${youPts} pts – ${botPts} pts)`;
    card.appendChild(el("p", "reveal-summary", reason));
  } else {
    card.appendChild(el("h2", undefined, `Round ${rev.roundNumber + 1} Reveal`));
    card.appendChild(
      el(
        "p",
        "reveal-summary",
        `Score: You ${youPts} pts (${youCtrl} won) • Bot ${botPts} pts (${botCtrl} won)`
      )
    );
  }

  const grid = el("div", "reveal-grid");
  for (const who of [
    { seat: snap.humanSeat, cls: "you", label: "You", pts: youPts, ctrl: youCtrl },
    { seat: snap.botSeat, cls: "bot", label: "Bot", pts: botPts, ctrl: botCtrl },
  ]) {
    const col = el("div", `reveal-col ${who.cls}`);
    col.append(
      el("div", `player-tag ${who.cls}`, who.label),
      el("div", "reveal-score", `${who.pts} pts`)
    );

    const secRow = el("div", "reveal-row");
    secRow.appendChild(el("span", undefined, "Secret"));
    const secCard = rev.secrets[who.seat];
    if (secCard) secRow.appendChild(cardThumb(secCard, true));
    col.appendChild(secRow);

    const discRow = el("div", "reveal-row");
    discRow.appendChild(el("span", undefined, "Discards"));
    const discCards = rev.discards[who.seat] ?? [];
    const dt = el("div", "thumb-group");
    for (const c of discCards) dt.appendChild(cardThumb(c));
    discRow.appendChild(dt);
    col.appendChild(discRow);

    grid.appendChild(col);
  }
  card.appendChild(grid);

  const viewBoardBtn = el("button", "btn-secondary", "View Board");
  viewBoardBtn.type = "button";
  viewBoardBtn.addEventListener("click", () => {
    revealHidden = true;
    render(controller.getSnapshot());
  });

  if (snap.phase === "match_over") {
    const row = el("div", "dock-actions");
    const menuBtn = el("button", "btn-secondary", "Settings");
    menuBtn.type = "button";
    menuBtn.addEventListener("click", () => {
      clearSelection();
      controller.openSetup();
    });
    const rematchBtn = el("button", "btn-primary", "Rematch");
    rematchBtn.type = "button";
    rematchBtn.addEventListener("click", () => {
      clearSelection();
      controller.startMatch();
    });
    row.append(menuBtn, viewBoardBtn, rematchBtn);
    card.appendChild(row);
  } else {
    const row = el("div", "dock-actions");
    const nextBtn = el("button", "btn-primary", "Next Round");
    nextBtn.type = "button";
    nextBtn.addEventListener("click", () => {
      clearSelection();
      controller.startNextRound();
    });
    row.append(viewBoardBtn, nextBtn);
    card.appendChild(row);
  }

  backdrop.appendChild(card);
  return backdrop;
}

function render(snap: ControllerSnapshot): void {
  appEl.innerHTML = "";

  if (snap.phase !== lastRenderedPhase) {
    lastRenderedPhase = snap.phase;
    revealHidden = false;
  }

  if (snap.phase === "setup" || !snap.state) {
    lastRenderedTurnKey = "";
    appEl.appendChild(renderSetup(snap));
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
  topBar.appendChild(el("div", "round-badge", `Round ${boardRoundNumber + 1}`));
  const scoreRow = el("div", "score-row");
  const youPill = el("span", "score-pill you");
  youPill.append(
    document.createTextNode(`You ${snap.matchScores.points[you]}`),
    el("span", "score-sub", `(${snap.matchScores.controlled[you]})`)
  );
  const botPill = el("span", "score-pill bot");
  botPill.append(
    document.createTextNode(`Bot ${snap.matchScores.points[bot]}`),
    el("span", "score-sub", `(${snap.matchScores.controlled[bot]})`)
  );
  scoreRow.append(youPill, botPill);
  topBar.appendChild(scoreRow);

  const menuBtn = el("button", "icon-btn", "Home");
  menuBtn.type = "button";
  menuBtn.addEventListener("click", () => {
    clearSelection();
    controller.openSetup();
  });
  topBar.appendChild(menuBtn);
  shell.appendChild(topBar);

  // Bot strip: single row [backs | S/D stash column | 2x2 tokens]
  const botStrip = el(
    "section",
    `bot-strip${snap.phase === "playing" && state.currentPlayer() === bot ? " active-turn" : ""}`
  );
  const botHandRow = el("div", "bot-hand-row");
  const backs = el("div", "bot-backs");
  if (!isRevealPhase) {
    for (let i = 0; i < state.hands[bot].length; i++) {
      const img = el("img", "mini-back");
      img.src = CARD_BACK_URL;
      img.alt = "Bot card";
      backs.appendChild(img);
    }
  }
  botHandRow.appendChild(backs);
  botHandRow.appendChild(
    renderStashColumn(boardSecrets[bot], boardDiscards[bot], isRevealPhase, "bot-stash", "Bot")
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
    const fav = boardFavor[i];
    const favBot = (bot === 0 && fav === -1) || (bot === 1 && fav === 1);
    const favYou = (you === 0 && fav === -1) || (you === 1 && fav === 1);

    const lane = el("div", `lane${favBot ? " favor-bot" : favYou ? " favor-you" : ""}`);
    const botCnt = boardInfluences[bot][i];
    const youCnt = boardInfluences[you][i];

    lane.appendChild(el("div", `lane-count bot${botCnt > 0 ? " has" : ""}`, String(botCnt)));

    const cardBox = el("div", "lane-card-box");
    cardBox.style.setProperty("--lane-accent", meta.accent);
    cardBox.style.setProperty("--lane-tint", meta.tint);
    cardBox.title = `${meta.label} (${meta.points} pts)`;
    const img = document.createElement("img");
    img.src = meta.iconUrl;
    img.alt = `${meta.label} (${meta.points})`;
    cardBox.appendChild(img);
    cardBox.appendChild(el("span", "lane-points", String(meta.points)));
    if (favBot) {
      const dot = el("span", "favor-dot bot");
      dot.setAttribute("aria-label", "Bot favor");
      cardBox.appendChild(dot);
    } else if (favYou) {
      const dot = el("span", "favor-dot you");
      dot.setAttribute("aria-label", "Your favor");
      cardBox.appendChild(dot);
    }
    lane.appendChild(cardBox);

    lane.appendChild(el("div", `lane-count you${youCnt > 0 ? " has" : ""}`, String(youCnt)));
    grid.appendChild(lane);
  }
  boardWrap.appendChild(grid);
  shell.appendChild(boardWrap);

  // Last move ticker
  shell.appendChild(
    el(
      "div",
      isRevealPhase ? "board-note" : "last-log",
      isRevealPhase
        ? `Final Round ${boardRoundNumber + 1} board (includes revealed Secrets)`
        : snap.lastLog
    )
  );

  // Context-sensitive action tray (reserve slot during reveal peek so board stays fixed)
  if (!isRevealPhase) {
    shell.appendChild(renderActionTray(snap));
  } else {
    shell.appendChild(el("section", "action-tray reveal-placeholder"));
  }

  // Player bottom dock: [Overlapping Hand | S/D Stash Column | 2x2 Tokens + Clear/Play]
  const dock = el("section", `player-dock${isHumanTurn ? " active-turn" : ""}`);
  const hand = isRevealPhase ? [] : state.hands[you];
  const yourStash = renderStashColumn(
    boardSecrets[you],
    boardDiscards[you],
    true,
    "dock-stash",
    "Secret"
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
    const img = document.createElement("img");
    img.src = CARD_META[item.card].imageUrl;
    img.alt = `${CARD_META[item.card].label} (${CARD_META[item.card].points})`;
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

  // Right-hand compact controls: 2x2 action tokens + Clear/Play
  const controls = el("div", "dock-controls");
  const tokenGrid = renderTokenPills(boardTokensUsed[you], isNormalActionTurn, hand.length, true);
  if (isNormalActionTurn && selectedToken === null) {
    tokenGrid.classList.add("needs-token");
  }
  controls.appendChild(tokenGrid);

  const pendingActionId = isNormalActionTurn ? buildPendingActionId(hand) : null;
  const actionsRow = el("div", "dock-actions");
  const clearBtn = el("button", "btn-secondary", "Clear");
  clearBtn.type = "button";
  clearBtn.disabled = !isNormalActionTurn || totalPickedCount() === 0;
  clearBtn.addEventListener("click", () => {
    clearPickedCards();
    render(controller.getSnapshot());
  });

  const confirmBtn = el("button", "btn-primary", "Play");
  confirmBtn.type = "button";
  confirmBtn.disabled = !isNormalActionTurn || pendingActionId === null;
  confirmBtn.addEventListener("click", () => {
    if (pendingActionId === null) return;
    clearSelection();
    controller.applyHumanAction(pendingActionId);
  });
  actionsRow.append(clearBtn, confirmBtn);
  controls.appendChild(actionsRow);
  dockBody.appendChild(controls);

  dock.appendChild(dockBody);
  shell.appendChild(dock);
  appEl.appendChild(shell);

  const modal = renderRevealModal(snap);
  if (modal) appEl.appendChild(modal);
}

// Initial render + warm up the bot model quietly in the Web Worker.
render(controller.getSnapshot());
controller.preload();
