import { CARDS } from "../core/constants";
import { CARD_META, SPINACH_AVATAR_URL } from "./cardArt";
import { getCardLabel, IRASUTOYA_URL, type Lang, STRINGS } from "./i18n";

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

export function renderRulesModal(lang: Lang, onClose: () => void): HTMLElement {
  const t = STRINGS[lang];
  const r = t.rules;

  const backdrop = el("div", "modal-backdrop rules-backdrop");
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) onClose();
  });

  const card = el("div", "modal-card rules-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", r.title);

  const header = el("div", "rules-header");
  header.appendChild(el("h2", undefined, r.title));

  const headerActions = el("div", "rules-header-actions");
  const closeBtn = el("button", "icon-btn square", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", r.closeAria);
  closeBtn.addEventListener("click", onClose);
  headerActions.appendChild(closeBtn);
  header.appendChild(headerActions);
  card.appendChild(header);

  const body = el("div", "rules-body");

  // Overview
  const themeSec = el("div", "rules-section");
  const overviewRow = el("div", "rules-overview-row");
  const mascot = el("img", "spinach-avatar rules");
  mascot.src = SPINACH_AVATAR_URL;
  mascot.alt = lang === "zh-TW" ? "菠菜" : "Spinach";
  const overviewText = el("div", "rules-overview-text");
  overviewText.append(el("h3", undefined, r.themeHeading), el("p", undefined, r.themeBody));
  overviewRow.append(mascot, overviewText);
  themeSec.appendChild(overviewRow);
  body.appendChild(themeSec);

  // Goal
  const goalSec = el("div", "rules-section rules-highlight");
  goalSec.append(el("h3", undefined, r.goalHeading), el("p", undefined, r.goalBody));
  body.appendChild(goalSec);

  // Components (7 item icons with name & points/count)
  const compSec = el("div", "rules-section");
  compSec.append(el("h3", undefined, r.componentsHeading), el("p", undefined, r.componentsIntro));
  const itemsGrid = el("div", "rules-items-grid");
  for (const code of CARDS) {
    const meta = CARD_META[code];
    const chip = el("div", "rules-item-chip");
    chip.style.setProperty("--lane-accent", meta.accent);
    chip.style.setProperty("--lane-tint", meta.tint);
    const img = document.createElement("img");
    img.src = meta.iconUrl;
    img.alt = getCardLabel(lang, code);
    chip.append(
      img,
      el("span", "rules-item-name", getCardLabel(lang, code)),
      el("span", "rules-item-pts", r.ptsShort(meta.points))
    );
    itemsGrid.appendChild(chip);
  }
  compSec.appendChild(itemsGrid);
  body.appendChild(compSec);

  // Setup
  const setupSec = el("div", "rules-section");
  setupSec.appendChild(el("h3", undefined, r.setupHeading));
  const setupList = el("ul", "rules-list");
  for (const line of r.setupItems) {
    setupList.appendChild(el("li", undefined, line));
  }
  setupSec.appendChild(setupList);
  body.appendChild(setupSec);

  // Actions
  const actSec = el("div", "rules-section");
  actSec.append(el("h3", undefined, r.actionsHeading), el("p", undefined, r.actionsIntro));
  const actList = el("div", "rules-actions-list");
  for (const act of r.actionsList) {
    const row = el("div", "rules-action-row");
    const badge = el("span", "rules-action-badge", `${t.tokenNames[act.key]} (${act.count})`);
    row.append(badge, el("span", "rules-action-desc", act.desc));
    actList.appendChild(row);
  }
  actSec.appendChild(actList);
  body.appendChild(actSec);

  // Scoring
  const scoreSec = el("div", "rules-section");
  scoreSec.appendChild(el("h3", undefined, r.scoringHeading));
  const scoreList = el("ul", "rules-list");
  for (const line of r.scoringItems) {
    scoreList.appendChild(el("li", undefined, line));
  }
  scoreSec.appendChild(scoreList);
  body.appendChild(scoreSec);

  // Footer credits
  const footer = el("div", "rules-footer");
  const links = el("div", "credit-links");
  const artWrap = el("span", undefined, `${t.artCreditPrefix} `);
  const artLink = el("a", undefined, "irasutoya.pro");
  artLink.href = IRASUTOYA_URL;
  artLink.target = "_blank";
  artLink.rel = "noopener noreferrer";
  artWrap.appendChild(artLink);
  links.appendChild(artWrap);
  footer.appendChild(links);
  body.appendChild(footer);

  card.appendChild(body);
  backdrop.appendChild(card);
  return backdrop;
}
