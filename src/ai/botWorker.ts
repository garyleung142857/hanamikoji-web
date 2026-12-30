import * as ort from "onnxruntime-web/wasm";
import { ismctsSearch, type ISMCTSConfig } from "./ismcts";
import {
  createOrtModelRunner,
  type ModelRegistry,
  type ModelRunner,
} from "./modelRunner";
import { buildPovStateFromEvents, type PovEvent } from "./povState";

export type BotWorkerRequest =
  | { type: "preload"; modelId: string; baseUrl: string }
  | {
      type: "search";
      requestId: number;
      modelId: string;
      baseUrl: string;
      pov: number;
      events: PovEvent[];
      config: Partial<ISMCTSConfig>;
      includeTopMoves?: boolean;
    }
  | { type: "dispose" };

export interface TopMoveEntry {
  actionId: number;
  visits: number;
  visitProb: number;
  qValue: number;
}

export type BotWorkerResponse =
  | { type: "loading"; modelId: string; phase: "registry" | "model" | "ready" }
  | {
      type: "progress";
      requestId: number;
      phase: "belief" | "search";
      done: number;
      total: number;
    }
  | {
      type: "result";
      requestId: number;
      actionId: number;
      thinkMs: number;
      beliefMs: number;
      searchMs: number;
      nEnumWorlds: number;
      nSims: number;
      rootValue: number;
      topMoves?: TopMoveEntry[];
    }
  | { type: "error"; requestId?: number; message: string };

let currentRunner: ModelRunner | null = null;
let currentModelId: string | null = null;

async function ensureModel(modelId: string, baseUrl: string): Promise<ModelRunner> {
  if (currentRunner && currentModelId === modelId) {
    return currentRunner;
  }

  if (currentRunner) {
    await currentRunner.dispose();
    currentRunner = null;
    currentModelId = null;
  }

  self.postMessage({ type: "loading", modelId, phase: "registry" } satisfies BotWorkerResponse);
  const regRes = await fetch(`${baseUrl}models/registry.json`);
  if (!regRes.ok) {
    throw new Error(`Failed to fetch registry.json (${regRes.status})`);
  }
  const registry = (await regRes.json()) as ModelRegistry;
  const spec = registry.models.find((m) => m.id === modelId);
  if (!spec) {
    throw new Error(`Unknown model id "${modelId}" in registry.json`);
  }

  self.postMessage({ type: "loading", modelId, phase: "model" } satisfies BotWorkerResponse);
  const modelRes = await fetch(`${baseUrl}${spec.onnx_path}`);
  if (!modelRes.ok) {
    throw new Error(`Failed to fetch model ${spec.onnx_path} (${modelRes.status})`);
  }
  const modelBytes = new Uint8Array(await modelRes.arrayBuffer());

  currentRunner = await createOrtModelRunner({
    ort,
    spec,
    modelSource: modelBytes,
    wasmPaths: `${baseUrl}ort/`,
    numThreads: 1,
  });
  currentModelId = modelId;
  self.postMessage({ type: "loading", modelId, phase: "ready" } satisfies BotWorkerResponse);
  return currentRunner;
}

self.onmessage = async (event: MessageEvent<BotWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "dispose") {
      if (currentRunner) {
        await currentRunner.dispose();
        currentRunner = null;
        currentModelId = null;
      }
      return;
    }

    if (msg.type === "preload") {
      await ensureModel(msg.modelId, msg.baseUrl);
      return;
    }

    if (msg.type === "search") {
      const t0 = performance.now();
      const runner = await ensureModel(msg.modelId, msg.baseUrl);

      // Reconstruct strictly from pure POV events (never receives opp private cards or deck).
      const povState = buildPovStateFromEvents(msg.pov, msg.events);
      const templateState = povState.toTemplateState();
      const oppSteps = povState.buildOppSteps();

      const res = await ismctsSearch({
        state: templateState,
        pov: msg.pov,
        tracker: povState.tracker,
        pendingGift: povState.pendingGift,
        pendingComp: povState.pendingComp,
        model: runner,
        config: msg.config,
        oppSteps,
        onProgress: (p) => {
          self.postMessage({
            type: "progress",
            requestId: msg.requestId,
            phase: p.phase,
            done: p.done,
            total: p.total,
          } satisfies BotWorkerResponse);
        },
      });

      const response: BotWorkerResponse = {
        type: "result",
        requestId: msg.requestId,
        actionId: res.action,
        thinkMs: performance.now() - t0,
        beliefMs: res.beliefMs,
        searchMs: res.searchMs,
        nEnumWorlds: res.nEnumWorlds,
        nSims: msg.config.simulations ?? 200,
        rootValue: res.rootValue,
      };

      if (msg.includeTopMoves) {
        const entries: TopMoveEntry[] = res.legalActions.map((actionId, i) => ({
          actionId,
          visits: res.visits[i],
          visitProb: res.visitProbs[i],
          qValue: res.qValues[i],
        }));
        entries.sort((a, b) => b.visits - a.visits || b.qValue - a.qValue);
        response.topMoves = entries.slice(0, 6);
      }

      self.postMessage(response);
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      requestId: msg.type === "search" ? msg.requestId : undefined,
      message: err instanceof Error ? err.message : String(err),
    } satisfies BotWorkerResponse);
  }
};
