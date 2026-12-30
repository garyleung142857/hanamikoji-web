import * as ort from "onnxruntime-web/wasm";
import type { ModelRegistry } from "../ai/modelRunner";

interface BenchMessage {
  type: "log" | "done" | "error";
  text?: string;
}

const post = (msg: BenchMessage) => self.postMessage(msg);
const log = (text: string) => post({ type: "log", text });

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / sorted.length;
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  return { mean, p50, p95 };
}

function fillSyntheticBatch(
  obs: Float32Array,
  trace: Float32Array,
  batchSize: number,
  obsDim: number,
  maxSeqLen: number,
  traceDim: number,
  seqLen: number
) {
  obs.fill(0);
  trace.fill(0);
  for (let b = 0; b < batchSize; b++) {
    const oBase = b * obsDim;
    for (let i = 0; i < obsDim; i++) {
      obs[oBase + i] = ((b * 31 + i * 17) % 10) * 0.1;
    }
    const tBase = b * maxSeqLen * traceDim;
    for (let t = 0; t < seqLen; t++) {
      trace[tBase + t * traceDim + (t % 5)] = 1;
      trace[tBase + t * traceDim + 5] = t % 2;
      trace[tBase + t * traceDim + 6 + (t % 7)] = 1;
    }
  }
}

async function runBench(baseUrl: string) {
  const registryRes = await fetch(`${baseUrl}models/registry.json`);
  if (!registryRes.ok) throw new Error(`Failed to fetch registry.json: ${registryRes.status}`);
  const registry = (await registryRes.json()) as ModelRegistry;
  const spec = registry.models[0];

  const obsDim = 80;
  const traceDim = 20;
  const maxSeqLen = spec.max_seq_len;
  const numActions = 508;

  log(`Model: ${spec.id} (${spec.onnx_path})`);
  log(`UserAgent: ${self.navigator.userAgent}`);

  // Single-threaded WASM served from local public/ort/ (no CDN, no COOP/COEP).
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = `${baseUrl}ort/`;

  const tFetch0 = performance.now();
  const modelRes = await fetch(`${baseUrl}${spec.onnx_path}`);
  if (!modelRes.ok) {
    throw new Error(
      `Failed to fetch ${spec.onnx_path} (${modelRes.status}). Did you copy az_stage1_v4.onnx into public/models/?`
    );
  }
  const modelBytes = new Uint8Array(await modelRes.arrayBuffer());
  const fetchMs = performance.now() - tFetch0;
  log(`Fetch model: ${(modelBytes.length / 1024).toFixed(1)} KB in ${fetchMs.toFixed(1)} ms`);

  const tCreate0 = performance.now();
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
  const createMs = performance.now() - tCreate0;
  log(`Cold WASM + session create: ${createMs.toFixed(1)} ms`);
  log(`Inputs:  ${session.inputNames.join(", ")}`);
  log(`Outputs: ${session.outputNames.join(", ")}`);

  const runBatch = async (batchSize: number, warmup: number, iters: number, seqLen: number) => {
    const obs = new Float32Array(batchSize * obsDim);
    const trace = new Float32Array(batchSize * maxSeqLen * traceDim);
    const traceLens = new BigInt64Array(batchSize).fill(BigInt(seqLen));
    fillSyntheticBatch(obs, trace, batchSize, obsDim, maxSeqLen, traceDim, seqLen);

    const once = async () => {
      const feeds: Record<string, ort.Tensor> = {
        [spec.io.state_input]: new ort.Tensor("float32", obs, [batchSize, obsDim]),
        [spec.io.trace_input!]: new ort.Tensor("float32", trace, [batchSize, maxSeqLen, traceDim]),
      };
      if (spec.io.trace_len_input) {
        feeds[spec.io.trace_len_input] = new ort.Tensor("int64", traceLens, [batchSize]);
      }
      const out = await session.run(feeds);
      if ((out[spec.io.policy_output].data as Float32Array).length !== batchSize * numActions) {
        throw new Error("Unexpected policy output length");
      }
    };

    for (let i = 0; i < warmup; i++) await once();
    const times: number[] = [];
    for (let i = 0; i < iters; i++) {
      const t0 = performance.now();
      await once();
      times.push(performance.now() - t0);
    }
    return stats(times);
  };

  log("");
  log("--- Batch Scaling (seq_len=10, padded max_seq_len=17) ---");
  log("batch | warmup | iters |   p50 ms |   p95 ms |  mean ms | ms/sample | evals/sec");
  const configs = [
    { batch: 1, warmup: 20, iters: 150 },
    { batch: 8, warmup: 10, iters: 80 },
    { batch: 16, warmup: 8, iters: 60 },
    { batch: 32, warmup: 6, iters: 40 },
    { batch: 128, warmup: 4, iters: 20 },
    { batch: 256, warmup: 2, iters: 10 },
  ];

  const results = new Map<number, { mean: number; p50: number; p95: number }>();
  for (const cfg of configs) {
    try {
      const s = await runBatch(cfg.batch, cfg.warmup, cfg.iters, 10);
      results.set(cfg.batch, s);
      const msPerSample = s.p50 / cfg.batch;
      const evalsPerSec = (cfg.batch * 1000) / s.p50;
      log(
        `${String(cfg.batch).padStart(5)} | ${String(cfg.warmup).padStart(6)} | ${String(cfg.iters).padStart(5)} | ${s.p50.toFixed(3).padStart(8)} | ${s.p95.toFixed(3).padStart(8)} | ${s.mean.toFixed(3).padStart(8)} | ${msPerSample.toFixed(4).padStart(9)} | ${evalsPerSec.toFixed(0).padStart(9)}`
      );
    } catch (err) {
      log(`${String(cfg.batch).padStart(5)} | FAILED: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  log("");
  log("--- seq_len Sensitivity (batch=1) ---");
  for (const sl of [0, 1, 10, 17]) {
    const s = await runBatch(1, 10, 80, sl);
    log(`seq_len=${String(sl).padStart(2)}: p50=${s.p50.toFixed(3)} ms, p95=${s.p95.toFixed(3)} ms`);
  }

  log("");
  log("--- Projected Move Time (NN eval only, excludes MCTS/PBS JS overhead) ---");
  const b1 = results.get(1);
  const b8 = results.get(8);
  const b16 = results.get(16);
  const b128 = results.get(128);
  const b256 = results.get(256);
  if (b1) {
    log(`200 sims @ batch=1:       ${(200 * b1.p50).toFixed(1)} ms`);
    log(`600 sims @ batch=1:       ${(600 * b1.p50).toFixed(1)} ms`);
  }
  if (b8) {
    log(`200 sims @ batch=8:       ${(Math.ceil(200 / 8) * b8.p50).toFixed(1)} ms`);
    log(`600 sims @ batch=8:       ${(Math.ceil(600 / 8) * b8.p50).toFixed(1)} ms`);
  }
  if (b16) {
    log(`200 sims @ batch=16:      ${(Math.ceil(200 / 16) * b16.p50).toFixed(1)} ms`);
    log(`600 sims @ batch=16:      ${(Math.ceil(600 / 16) * b16.p50).toFixed(1)} ms`);
  }
  if (b128) log(`full_chain 5 steps x 128: ${(5 * b128.p50).toFixed(1)} ms`);
  if (b256) log(`full_chain 5 steps x 256: ${(5 * b256.p50).toFixed(1)} ms`);

  await session.release();
}

self.onmessage = async (event: MessageEvent<{ baseUrl: string }>) => {
  try {
    await runBench(event.data.baseUrl);
    post({ type: "done" });
  } catch (err) {
    post({
      type: "error",
      text: err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err),
    });
  }
};
