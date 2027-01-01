import type { BeliefMode } from "../ai/ismcts";
import type { Card } from "../core/constants";

export type DifficultyId = "instant" | "easy" | "standard" | "strong";
export type SeatPreference = "first" | "second" | "random";

export interface DifficultyPreset {
  id: DifficultyId;
  label: string;
  subtitle: string;
  simulations: number;
  beliefMode: BeliefMode;
  useResponseMask: boolean;
}

export const DIFFICULTY_PRESETS: readonly DifficultyPreset[] = [
  {
    id: "instant",
    label: "Instant",
    subtitle: "Policy net only (0 sims)",
    simulations: 0,
    beliefMode: "exact_uniform",
    useResponseMask: false,
  },
  {
    id: "easy",
    label: "Easy",
    subtitle: "Uniform belief, 48 sims",
    simulations: 48,
    beliefMode: "exact_uniform",
    useResponseMask: false,
  },
  {
    id: "standard",
    label: "Standard",
    subtitle: "Full-chain belief, 200 sims",
    simulations: 200,
    beliefMode: "full_chain",
    useResponseMask: false,
  },
  {
    id: "strong",
    label: "Strong",
    subtitle: "Full-chain belief, 600 sims",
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
