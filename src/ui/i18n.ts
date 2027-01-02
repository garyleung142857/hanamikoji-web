import { ActionType, type Card, decodeAction } from "../core/constants";
import type { DifficultyId } from "./types";

export type Lang = "en" | "zh-TW";

export const LANG_KEY = "hanamikoji_web_lang_v1";
export const GITHUB_REPO_URL = "https://github.com/garyleung142857/hanamikoji-web";
export const IRASUTOYA_URL = "https://irasutoya.pro/";
export const HANAMIKOJI_BGG_URL = "https://boardgamegeek.com/boardgame/158600/hanamikoji";

export type LogEvent =
  | { kind: "round_start"; roundNumber: number; humanStarts: boolean; humanDrew?: Card }
  | { kind: "action"; byHuman: boolean; actionId: number; humanDrew?: Card };

export function loadLang(): Lang {
  try {
    const raw = localStorage.getItem(LANG_KEY);
    if (raw === "en" || raw === "zh-TW") return raw;
  } catch {
    // ignore storage errors
  }
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh")) {
    return "zh-TW";
  }
  return "en";
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // ignore storage errors
  }
}

export const CARD_LABELS: Record<Lang, Record<Card, string>> = {
  en: {
    A: "Piano",
    B: "Rope",
    C: "Fan",
    D: "Fountain",
    E: "Box",
    F: "Basket",
    G: "Bowl",
  },
  "zh-TW": {
    A: "鋼琴",
    B: "彩繩",
    C: "風扇",
    D: "水盆",
    E: "布盒",
    F: "藤籃",
    G: "糧兜",
  },
};

export function getCardLabel(lang: Lang, code: Card): string {
  return CARD_LABELS[lang][code];
}

export interface Translation {
  htmlLang: string;
  pageTitle: string;
  appTitle: string;
  appSubtitle: string;
  langToggleLabel: string;
  langToggleAria: string;
  rulesBtn: string;
  rulesAria: string;
  githubLink: string;
  artCreditPrefix: string;
  turnOrder: string;
  seatFirst: string;
  seatSecond: string;
  seatRandom: string;
  botDifficulty: string;
  presets: Record<DifficultyId, { label: string; subtitle: string }>;
  newMatch: string;
  resume: string;
  playMatch: string;
  roundLabel: (n: number) => string;
  you: string;
  bot: string;
  home: string;
  tokenNames: Record<ActionType.SECRET | ActionType.DISCARD | ActionType.GIFT | ActionType.COMPETITION, string>;
  tokenTitle: (name: string, count: number) => string;
  clear: string;
  play: string;
  choose: string;
  stashSecretLabel: string;
  stashDiscardLabel: string;
  botCardAlt: string;
  botHandCount: (n: number) => string;
  botFavorAria: string;
  youFavorAria: string;
  botPreparing: string;
  botLoadingModel: string;
  botChoosing: string;
  botThinking: string;
  botReadingHand: (done: number, total: number) => string;
  botThinkingProgress: (done: number, total: number) => string;
  youChoseGift: string;
  botChoseGift: string;
  youChosePair: string;
  botChosePair: string;
  botChoosingGift: string;
  botChoosingPair: string;
  drawing: string;
  roundComplete: string;
  botsTurn: string;
  lastMoveMs: (ms: number) => string;
  waiting: string;
  chooseGift: string;
  botKeepsTwo: string;
  choosePair: string;
  botGetsOtherPair: string;
  takeCardAria: (label: string, pts: number) => string;
  takePileAria: (side: "L" | "R", cards: string) => string;
  leftSide: string;
  rightSide: string;
  selectToken: string;
  thenPickCards: string;
  pickCardsTitle: (tokenName: string, need: number) => string;
  pickedCount: (picked: number, need: number) => string;
  removeCardTitle: (label: string) => string;
  compBuildHint: string;
  showResults: string;
  rematch: string;
  nextRound: string;
  youWin: string;
  botWins: string;
  draw: string;
  finalScore: (youPts: number, botPts: number) => string;
  itemsWon: (youCtrl: number, botCtrl: number, youPts: number, botPts: number) => string;
  roundRevealTitle: (n: number) => string;
  roundRevealSummary: (youPts: number, youCtrl: number, botPts: number, botCtrl: number) => string;
  ptsUnit: (pts: number) => string;
  secretLabel: string;
  discardsLabel: string;
  viewBoard: string;
  settings: string;
  finalBoardNote: (n: number) => string;
  illegalMove: string;
  workerError: (msg: string) => string;
  leftPile: string;
  rightPile: string;
  rules: {
    title: string;
    closeAria: string;
    themeHeading: string;
    themeBody: string;
    goalHeading: string;
    goalBody: string;
    componentsHeading: string;
    componentsIntro: string;
    ptsShort: (pts: number) => string;
    setupHeading: string;
    setupItems: string[];
    actionsHeading: string;
    actionsIntro: string;
    actionsList: Array<{ key: ActionType.SECRET | ActionType.DISCARD | ActionType.GIFT | ActionType.COMPETITION; count: number; desc: string }>;
    scoringHeading: string;
    scoringItems: string[];
    referencePrefix: string;
    referenceLink: string;
    referenceSuffix: string;
  };
}

export const STRINGS: Record<Lang, Translation> = {
  en: {
    htmlLang: "en",
    pageTitle: "Spinach-koji - vs Bot",
    appTitle: "Spinach-koji",
    appSubtitle: "Play locally in your browser against the AI bot.",
    langToggleLabel: "繁中",
    langToggleAria: "Switch to Traditional Chinese",
    rulesBtn: "Rules",
    rulesAria: "How to play",
    githubLink: "GitHub",
    artCreditPrefix: "Icons generated with",
    turnOrder: "Turn Order",
    seatFirst: "Go First",
    seatSecond: "Go Second",
    seatRandom: "Random",
    botDifficulty: "Opponent",
    presets: {
      chick: { label: "Chick", subtitle: "Picks whatever catches its eye." },
      goose: { label: "Goose", subtitle: "Counts points carefully, misses traps." },
      dove: { label: "Dove", subtitle: "Good instincts, occasionally slips up." },
      parrot: { label: "Parrot", subtitle: "Loves giving you no real choice." },
      magpie: { label: "Magpie", subtitle: "Overestimates high-value items." },
      sparrow: { label: "Sparrow", subtitle: "Overvalues collecting small items." },
      hawk: { label: "Hawk", subtitle: "Aggressive — pushes to win this round." },
      penguin: { label: "Penguin", subtitle: "Defensive — avoids losing this round." },
      swallow: { label: "Swallow", subtitle: "Steady and balanced, no special quirks." },
      owl: { label: "Owl", subtitle: "Watches your moves carefully." },
      crow: { label: "Crow", subtitle: "Deep-thought planner." },
    },
    newMatch: "New Match",
    resume: "Resume",
    playMatch: "Play Match",
    roundLabel: (n) => `Round ${n}`,
    you: "You",
    bot: "Bot",
    home: "Home",
    tokenNames: {
      [ActionType.SECRET]: "Secret",
      [ActionType.DISCARD]: "Discard",
      [ActionType.GIFT]: "Gift",
      [ActionType.COMPETITION]: "Comp",
    },
    tokenTitle: (name, count) => `${name} (${count} card${count > 1 ? "s" : ""})`,
    clear: "Clear",
    play: "Play",
    choose: "Choose",
    stashSecretLabel: "S",
    stashDiscardLabel: "D",
    botCardAlt: "Bot card",
    botHandCount: (n) => `${n}×`,
    botFavorAria: "Bot favor",
    youFavorAria: "Your favor",
    botPreparing: "Preparing bot…",
    botLoadingModel: "Loading model…",
    botChoosing: "Choosing…",
    botThinking: "Thinking…",
    botReadingHand: (done, total) => `Reading hand (${done}/${total})`,
    botThinkingProgress: (done, total) => `Thinking (${done}/${total})`,
    youChoseGift: "You chose 1 Gift card",
    botChoseGift: "Bot chose 1 Gift card",
    youChosePair: "You chose 1 Pair",
    botChosePair: "Bot chose 1 Pair",
    botChoosingGift: "Bot choosing 1 Gift card",
    botChoosingPair: "Bot choosing 1 Pair",
    drawing: "Drawing…",
    roundComplete: "Round Complete",
    botsTurn: "Bot’s Turn",
    lastMoveMs: (ms) => `Last move: ${ms} ms`,
    waiting: "Waiting…",
    chooseGift: "Choose 1 Gift card",
    botKeepsTwo: "Bot keeps the other 2",
    choosePair: "Choose 1 Pair",
    botGetsOtherPair: "Bot gets the other pair",
    takeCardAria: (label, pts) => `Take ${label} (${pts})`,
    takePileAria: (side, cards) => `Take ${side === "L" ? "Left" : "Right"}: ${cards}`,
    leftSide: "Left",
    rightSide: "Right",
    selectToken: "Select an action token",
    thenPickCards: "Then pick cards below",
    pickCardsTitle: (tokenName, need) => `${tokenName}: pick ${need} card${need > 1 ? "s" : ""}`,
    pickedCount: (picked, need) => `${picked}/${need} picked`,
    removeCardTitle: (label) => `Remove ${label}`,
    compBuildHint: "Fills Left pile, then Right pile. Tap any card to unselect.",
    showResults: "Show Results",
    rematch: "Rematch",
    nextRound: "Next Round",
    youWin: "You Win!",
    botWins: "Bot Wins",
    draw: "Draw",
    finalScore: (youPts, botPts) => `Final score: ${youPts} pts – ${botPts} pts`,
    itemsWon: (youCtrl, botCtrl, youPts, botPts) =>
      `Items won: ${youCtrl} – ${botCtrl} (${youPts} pts – ${botPts} pts)`,
    roundRevealTitle: (n) => `Round ${n} Reveal`,
    roundRevealSummary: (youPts, youCtrl, botPts, botCtrl) =>
      `Score: You ${youPts} pts (${youCtrl} won) • Bot ${botPts} pts (${botCtrl} won)`,
    ptsUnit: (pts) => `${pts} pts`,
    secretLabel: "Secret",
    discardsLabel: "Discards",
    viewBoard: "View Board",
    settings: "Settings",
    finalBoardNote: (n) => `Final Round ${n} board (includes revealed Secrets)`,
    illegalMove: "That move is not legal right now.",
    workerError: (msg) => `Bot worker error: ${msg}`,
    leftPile: "Left pile",
    rightPile: "Right pile",
    rules: {
      title: "How to Play",
      closeAria: "Close rules",
      themeHeading: "Overview",
      themeBody:
        "A 2-player game of influence and deduction adapted from Hanamikoji (Spinach Lane / 菠菜小路 theme: win the favor of Spinach the pigeon with her favorite items).",
      goalHeading: "Goal",
      goalBody:
        "At the end of a round, hold 11+ total points from favored items, or control 4+ of the 7 items.",
      componentsHeading: "Items (21-card deck)",
      componentsIntro: "Each item appears in the deck as many times as its point value.",
      ptsShort: (pts) => `${pts} pts`,
      setupHeading: "Setup (per round)",
      setupItems: [
        "Shuffle the 21 item cards and deal 6 to each player.",
        "1 card stays set aside face-down (hidden, out of play) and 8 remain in the deck.",
        "Starting player alternates each round. Before each action, draw 1 card from the deck.",
      ],
      actionsHeading: "Actions",
      actionsIntro: "Use each of your 4 action tokens exactly once per round, in any order.",
      actionsList: [
        {
          key: ActionType.SECRET,
          count: 1,
          desc: "Hide 1 card face-down. It is revealed and counts as influence at round end.",
        },
        {
          key: ActionType.DISCARD,
          count: 2,
          desc: "Put 2 cards face-down out of play. They do not count toward influence.",
        },
        {
          key: ActionType.GIFT,
          count: 3,
          desc: "Show 3 cards. Opponent takes 1; you keep the other 2 as influence.",
        },
        {
          key: ActionType.COMPETITION,
          count: 4,
          desc: "Show 4 cards split into 2 pairs. Opponent picks 1 pair; you keep the other pair.",
        },
      ],
      scoringHeading: "Round End & Favor",
      scoringItems: [
        "Reveal both Secrets and add them to their owner’s influence.",
        "For each item, whoever has more cards wins its favor dot (red = you, blue = bot).",
        "Ties keep the previous favor holder. Favor is the only thing that carries into the next round.",
        "If someone has 11+ points they win immediately; otherwise 4+ items wins.",
      ],
      referencePrefix: "Adapted from ",
      referenceLink: "Hanamikoji (花見小路)",
      referenceSuffix: "",
    },
  },
  "zh-TW": {
    htmlLang: "zh-Hant",
    pageTitle: "菠菜小路 — 對戰電腦",
    appTitle: "菠菜小路",
    appSubtitle: "在瀏覽器本機與 AI 對戰的雙人卡牌遊戲。",
    langToggleLabel: "EN",
    langToggleAria: "Switch to English",
    rulesBtn: "規則",
    rulesAria: "遊戲規則",
    githubLink: "GitHub",
    artCreditPrefix: "圖示製作工具：",
    turnOrder: "先後手",
    seatFirst: "先手",
    seatSecond: "後手",
    seatRandom: "隨機",
    botDifficulty: "對手",
    presets: {
      chick: { label: "小雞", subtitle: "隨手出牌，想到什麼出什麼。" },
      goose: { label: "呆鵝", subtitle: "會算眼前分數，常漏看陷阱。" },
      dove: { label: "斑鳩", subtitle: "直覺不錯，偶爾會失手。" },
      parrot: { label: "鸚鵡", subtitle: "只要能讓你沒得選，就一定會那樣出。" },
      magpie: { label: "喜鵲", subtitle: "特別偏愛高分的物品。" },
      sparrow: { label: "麻雀", subtitle: "喜歡搶佔低分的小東西。" },
      hawk: { label: "老鷹", subtitle: "積極進攻，一心想在這回合分出勝負。" },
      penguin: { label: "企鵝", subtitle: "防守型，只求這回合穩穩不輸。" },
      swallow: { label: "燕子", subtitle: "穩健均衡，沒有特別偏好。" },
      owl: { label: "貓頭鷹", subtitle: "會仔細觀察並推測你的手牌。" },
      crow: { label: "烏鴉", subtitle: "深思熟慮，反覆推演各種可能。" },
    },
    newMatch: "新對局",
    resume: "繼續",
    playMatch: "開始對局",
    roundLabel: (n) => `第 ${n} 回合`,
    you: "你",
    bot: "電腦",
    home: "主頁",
    tokenNames: {
      [ActionType.SECRET]: "秘密",
      [ActionType.DISCARD]: "棄牌",
      [ActionType.GIFT]: "贈與",
      [ActionType.COMPETITION]: "競爭",
    },
    tokenTitle: (name, count) => `${name}（${count} 張）`,
    clear: "清除",
    play: "出牌",
    choose: "選擇",
    stashSecretLabel: "秘",
    stashDiscardLabel: "棄",
    botCardAlt: "電腦手牌",
    botHandCount: (n) => `${n}張`,
    botFavorAria: "電腦擁有",
    youFavorAria: "你擁有",
    botPreparing: "準備中…",
    botLoadingModel: "載入模型中…",
    botChoosing: "選擇中…",
    botThinking: "思考中…",
    botReadingHand: (done, total) => `推論手牌 (${done}/${total})`,
    botThinkingProgress: (done, total) => `思考中 (${done}/${total})`,
    youChoseGift: "你選擇了 1 張贈與牌",
    botChoseGift: "電腦選擇了 1 張贈與牌",
    youChosePair: "你選擇了 1 組牌",
    botChosePair: "電腦選擇了 1 組牌",
    botChoosingGift: "電腦正在選擇贈與牌",
    botChoosingPair: "電腦正在選擇一組牌",
    drawing: "抽牌中…",
    roundComplete: "回合結束",
    botsTurn: "電腦回合",
    lastMoveMs: (ms) => `上次耗時：${ms} ms`,
    waiting: "等待中…",
    chooseGift: "選擇 1 張贈與牌",
    botKeepsTwo: "其餘 2 張歸電腦",
    choosePair: "選擇 1 組牌",
    botGetsOtherPair: "另一組歸電腦",
    takeCardAria: (label, pts) => `選擇 ${label}（${pts} 分）`,
    takePileAria: (side, cards) => `選擇${side === "L" ? "左組" : "右組"}：${cards}`,
    leftSide: "左組",
    rightSide: "右組",
    selectToken: "選擇一個行動",
    thenPickCards: "然後在下方選擇手牌",
    pickCardsTitle: (tokenName, need) => `${tokenName}：選擇 ${need} 張牌`,
    pickedCount: (picked, need) => `已選 ${picked}/${need} 張`,
    removeCardTitle: (label) => `移除 ${label}`,
    compBuildHint: "依序填入左組與右組，點擊卡片可取消選擇。",
    showResults: "查看結算",
    rematch: "再玩一局",
    nextRound: "下一回合",
    youWin: "你贏了！",
    botWins: "電腦獲勝",
    draw: "平手",
    finalScore: (youPts, botPts) => `最終分數：${youPts} 分 – ${botPts} 分`,
    itemsWon: (youCtrl, botCtrl, youPts, botPts) =>
      `擁有物品：${youCtrl} – ${botCtrl}（${youPts} 分 – ${botPts} 分）`,
    roundRevealTitle: (n) => `第 ${n} 回合結算`,
    roundRevealSummary: (youPts, youCtrl, botPts, botCtrl) =>
      `分數：你 ${youPts} 分（${youCtrl} 張）• 電腦 ${botPts} 分（${botCtrl} 張）`,
    ptsUnit: (pts) => `${pts} 分`,
    secretLabel: "秘密牌",
    discardsLabel: "棄牌",
    viewBoard: "查看桌面",
    settings: "設定",
    finalBoardNote: (n) => `第 ${n} 回合最終桌面（已翻開秘密牌）`,
    illegalMove: "目前無法執行這個行動。",
    workerError: (msg) => `AI 執行錯誤：${msg}`,
    leftPile: "左組",
    rightPile: "右組",
    rules: {
      title: "遊戲規則",
      closeAria: "關閉規則",
      themeHeading: "背景",
      themeBody: "菠菜是快樂的鴿子，兩位鏟屎官用菠菜喜歡的物品，吸引她的注意。",
      goalHeading: "遊戲目標",
      goalBody: "回合結算時擁有 11 分以上，或擁有 4 張以上目標卡。",
      componentsHeading: "物品卡（共 21 張）",
      componentsIntro: "每款物品卡的張數，就是其對應目標卡的分數。",
      ptsShort: (pts) => `${pts} 分`,
      setupHeading: "每回合配置",
      setupItems: [
        "洗勻 21 張物品卡，每位玩家發 6 張手牌。",
        "1 張牌保留於牌堆底（不會被抽到、不可觀看），餘下 8 張作為牌山。",
        "由起始玩家開始輪流行動（每回合互換先手）；每次行動前先抽 1 張牌。",
      ],
      actionsHeading: "4 種行動",
      actionsIntro: "沒有固定次序，但每回合每位玩家只能使用每種行動各一次。",
      actionsList: [
        {
          key: ActionType.SECRET,
          count: 1,
          desc: "選 1 張手牌正面朝下保留，於回合結束時翻開並計入自己的物品區。",
        },
        {
          key: ActionType.DISCARD,
          count: 2,
          desc: "選 2 張手牌正面朝下移出遊戲，不會結算。",
        },
        {
          key: ActionType.GIFT,
          count: 3,
          desc: "選 3 張手牌亮出，讓對手選 1 張，餘下 2 張放到自己的物品區。",
        },
        {
          key: ActionType.COMPETITION,
          count: 4,
          desc: "選 4 張手牌分為 2 組各 2 張亮出，讓對手選 1 組，餘下 1 組歸自己。",
        },
      ],
      scoringHeading: "回合結算與贏家",
      scoringItems: [
        "將秘密牌翻開放到對應物品區。",
        "每張目標卡對比雙方物品數，較多者取得擁有權（紅點 = 你，藍點 = 電腦）。",
        "若一樣多則維持原狀；擁有權是唯一會保留到下一回合的狀態。",
        "有人總分達 11 分以上立即勝出；否則擁有 4 張以上目標卡者勝出。",
      ],
      referencePrefix: "《菠菜小路》改編自《",
      referenceLink: "花見小路",
      referenceSuffix: "》。",
    },
  },
};

export function formatLogEvent(lang: Lang, ev: LogEvent): string {
  const t = STRINGS[lang];
  const card = (c: string) => getCardLabel(lang, c as Card);
  let base: string;
  if (ev.kind === "round_start") {
    const r = t.roundLabel(ev.roundNumber + 1);
    if (lang === "zh-TW") {
      base = ev.humanStarts ? `${r} — 你先手` : `${r} — 電腦先手`;
    } else {
      base = ev.humanStarts ? `${r} — You start` : `${r} — Bot starts`;
    }
  } else {
    const actor = ev.byHuman ? t.you : t.bot;
    const { actionType, choices } = decodeAction(ev.actionId);
    if (lang === "zh-TW") {
      switch (actionType) {
        case ActionType.SECRET:
          base = ev.byHuman ? `你蓋下秘密牌：${card(choices[0])}` : "電腦出了秘密";
          break;
        case ActionType.DISCARD:
          base = ev.byHuman
            ? `你棄掉了 ${card(choices[0])} 與 ${card(choices[1])}`
            : "電腦出了棄牌";
          break;
        case ActionType.GIFT:
          base = `${actor}提出贈與：${choices.map(card).join("、")}`;
          break;
        case ActionType.COMPETITION:
          base = `${actor}提出競爭：[${card(choices[0])}, ${card(choices[1])}] vs [${card(choices[2])}, ${card(choices[3])}]`;
          break;
        case ActionType.RESPOND_GIFT:
          base = `${actor}選擇了 ${card(choices[0])}`;
          break;
        case ActionType.RESPOND_COMPETITION:
          base = `${actor}選擇了${choices[0] === "L" ? "左組" : "右組"}`;
          break;
      }
    } else {
      switch (actionType) {
        case ActionType.SECRET:
          base = ev.byHuman ? `You hid ${card(choices[0])} as Secret` : "Bot played Secret";
          break;
        case ActionType.DISCARD:
          base = ev.byHuman
            ? `You discarded ${card(choices[0])} & ${card(choices[1])}`
            : "Bot played Discard";
          break;
        case ActionType.GIFT:
          base = `${actor} offered Gift: ${choices.map(card).join(", ")}`;
          break;
        case ActionType.COMPETITION:
          base = `${actor} offered Comp: [${card(choices[0])}, ${card(choices[1])}] vs [${card(choices[2])}, ${card(choices[3])}]`;
          break;
        case ActionType.RESPOND_GIFT:
          base = `${actor} took ${card(choices[0])}`;
          break;
        case ActionType.RESPOND_COMPETITION:
          base = `${actor} took ${choices[0] === "L" ? "Left" : "Right"} pair`;
          break;
      }
    }
  }
  if (ev.humanDrew) {
    const drawNote =
      lang === "zh-TW"
        ? `你抽到 ${card(ev.humanDrew)}`
        : `You drew ${card(ev.humanDrew)}`;
    return `${base} · ${drawNote}`;
  }
  return base;
}
