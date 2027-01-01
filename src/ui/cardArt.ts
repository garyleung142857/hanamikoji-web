import type { Card } from "../core/constants";
import item1 from "./cards/item_1.png";
import item2 from "./cards/item_2.png";
import item3 from "./cards/item_3.png";
import item4 from "./cards/item_4.png";
import item5 from "./cards/item_5.png";
import item6 from "./cards/item_6.png";
import item7 from "./cards/item_7.png";
import itemBack from "./cards/item_back.png";
import icon1 from "./items/icon_1.png";
import icon2 from "./items/icon_2.png";
import icon3 from "./items/icon_3.png";
import icon4 from "./items/icon_4.png";
import icon5 from "./items/icon_5.png";
import icon6 from "./items/icon_6.png";
import icon7 from "./items/icon_7.png";
import spinachAvatar from "./spinach_avatar.jpg";

export const SPINACH_AVATAR_URL: string = spinachAvatar;

export interface CardMeta {
  code: Card;
  points: number;
  label: string;
  accent: string;
  tint: string;
  imageUrl: string;
  iconUrl: string;
}

export const CARD_BACK_URL: string = itemBack;

export const CARD_META: Record<Card, CardMeta> = {
  A: {
    code: "A",
    points: 2,
    label: "Piano",
    accent: "#5e8f91",
    tint: "#dff0f0",
    imageUrl: item1,
    iconUrl: icon1,
  },
  B: {
    code: "B",
    points: 2,
    label: "Rope",
    accent: "#946568",
    tint: "#f5e3e4",
    imageUrl: item2,
    iconUrl: icon2,
  },
  C: {
    code: "C",
    points: 2,
    label: "Fan",
    accent: "#60915c",
    tint: "#e2f2df",
    imageUrl: item3,
    iconUrl: icon3,
  },
  D: {
    code: "D",
    points: 3,
    label: "Fountain",
    accent: "#8e755c",
    tint: "#f2e9df",
    imageUrl: item4,
    iconUrl: icon4,
  },
  E: {
    code: "E",
    points: 3,
    label: "Box",
    accent: "#5f7894",
    tint: "#dfe8f2",
    imageUrl: item5,
    iconUrl: icon5,
  },
  F: {
    code: "F",
    points: 4,
    label: "Basket",
    accent: "#85885f",
    tint: "#eef0df",
    imageUrl: item6,
    iconUrl: icon6,
  },
  G: {
    code: "G",
    points: 5,
    label: "Bowl",
    accent: "#666497",
    tint: "#e3e3f5",
    imageUrl: item7,
    iconUrl: icon7,
  },
};
