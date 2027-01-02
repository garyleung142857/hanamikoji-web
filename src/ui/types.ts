import type { BeliefMode, RoundEndMode, ValueBiasKind } from "../ai/ismcts";
import type { Card } from "../core/constants";

export type DifficultyId =
  | "chick"
  | "goose"
  | "dove"
  | "parrot"
  | "magpie"
  | "sparrow"
  | "hawk"
  | "penguin"
  | "swallow"
  | "owl"
  | "crow";

export type BotEngineKind = "ismcts" | "heuristic" | "random";
export type SeatPreference = "first" | "second" | "random";

export interface DifficultyPreset {
  id: DifficultyId;
  engine: BotEngineKind;
  simulations: number;
  beliefMode: BeliefMode;
  useResponseMask: boolean;
  temperature?: number;
  policyEpsilon?: number;
  preferNoChoice?: boolean;
  valueBias?: ValueBiasKind;
  valueBiasWeight?: number;
  roundEndMode?: RoundEndMode;
}

export const DEFAULT_DIFFICULTY_ID: DifficultyId = "dove";

export const DIFFICULTY_PRESETS: readonly DifficultyPreset[] = [
  {
    id: "chick",
    engine: "random",
    simulations: 0,
    beliefMode: "exact_uniform",
    useResponseMask: false,
  },
  {
    id: "goose",
    engine: "heuristic",
    simulations: 0,
    beliefMode: "exact_uniform",
    useResponseMask: false,
  },
  {
    id: "dove",
    engine: "ismcts",
    simulations: 0,
    beliefMode: "exact_uniform",
    useResponseMask: false,
    temperature: 1.0,
    policyEpsilon: 0,
  },
  {
    id: "parrot",
    engine: "ismcts",
    simulations: 120,
    beliefMode: "exact_uniform",
    useResponseMask: false,
    preferNoChoice: true,
  },
  {
    id: "magpie",
    engine: "ismcts",
    simulations: 120,
    beliefMode: "exact_uniform",
    useResponseMask: false,
    valueBias: "high_cards",
    valueBiasWeight: 1.0,
  },
  {
    id: "sparrow",
    engine: "ismcts",
    simulations: 120,
    beliefMode: "exact_uniform",
    useResponseMask: false,
    valueBias: "low_cards",
    valueBiasWeight: 1.0,
  },
  {
    id: "hawk",
    engine: "ismcts",
    simulations: 120,
    beliefMode: "exact_uniform",
    useResponseMask: false,
    roundEndMode: "aggressive",
  },
  {
    id: "penguin",
    engine: "ismcts",
    simulations: 120,
    beliefMode: "exact_uniform",
    useResponseMask: false,
    roundEndMode: "defensive",
  },
  {
    id: "swallow",
    engine: "ismcts",
    simulations: 120,
    beliefMode: "exact_uniform",
    useResponseMask: false,
  },
  {
    id: "owl",
    engine: "ismcts",
    simulations: 200,
    beliefMode: "full_chain",
    useResponseMask: false,
  },
  {
    id: "crow",
    engine: "ismcts",
    simulations: 600,
    beliefMode: "full_chain",
    useResponseMask: false,
  },
];

export const DEFAULT_MODEL_ID = "az_stage1_v4";

export interface MatchSettings {
  difficulty: DifficultyId;
  seat: SeatPreference;
}

export interface RoundRevealSummary {
  roundNumber: number;
  secrets: [Card | null, Card | null];
  discards: [Card[] | null, Card[] | null];
  influencesAfter: [number[], number[]]; // includes revealed secrets
  favorBefore: number[];
  favorAfter: number[];
  points: [number, number];
  controlled: [number, number];
  gameOver: boolean;
  winner: number | null; // 0, 1, or null
}

export interface BotStatus {
  kind: "idle" | "loading" | "thinking";
  label: string;
  code?: "preparing" | "loading_model" | "choosing" | "thinking" | "belief" | "search";
  done?: number;
  total?: number;
  progress?: number; // 0..1
}

export type GamePhase = "setup" | "playing" | "round_reveal" | "match_over";
