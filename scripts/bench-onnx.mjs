import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import * as ort from "onnxruntime-web";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const registryPath = path.join(rootDir, "public", "models", "registry.json");
const modelIoPath = path.join(rootDir, "tests", "fixtures", "model_io.json");

const registry = JSON.parse(readFileSync(registryPath, "utf-8"));
const spec = registry.models[0];
const onnxPath = path.join(rootDir, "public", spec.onnx_path);

if (!existsSync(onnxPath)) {
  console.error(`Missing ONNX file: ${onnxPath}`);
  console.error("Copy dist/web_bundle/models/az_stage1_v4.onnx into public/models/ first.");
  process.exit(1);
}

const modelIo = JSON.parse(readFileSync(modelIoPath, "utf-8"));
const onnxBytes = new Uint8Array(readFileSync(onnxPath));
const sha256 = createHash("sha256").update(onnxBytes).digest("hex");
const wasmPath = path.join(rootDir, "public", "ort", "ort-wasm-simd-threaded.wasm");
const wasmSizeMB = existsSync(wasmPath) ? statSync(wasmPath).size / (1024 * 1024) : 0;

const obsDim = 80;
const traceDim = 20;
const maxSeqLen = spec.max_seq_len;
const numActions = 508;

function flattenTrace(trace) {
  const out = new Float32Array(maxSeqLen * traceDim);
  for (let t = 0; t < Math.min(trace.length, maxSeqLen); t++) {
    out.set(trace[t], t * traceDim);
  }
  return out;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / sorted.length;
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  return { mean, p50, p95 };
}

function makeBatchData(batchSize, seqLenFilter) {
  const cases = seqLenFilter === undefined
    ? modelIo.cases
    : modelIo.cases.filter((c) => c.seq_len === seqLenFilter);
  const src = cases.length > 0 ? cases : modelIo.cases;
  const obs = new Float32Array(batchSize * obsDim);
  const trace = new Float32Array(batchSize * maxSeqLen * traceDim);
  const traceLens = new BigInt64Array(batchSize);
  for (let b = 0; b < batchSize; b++) {
    const c = src[b % src.length];
    obs.set(c.obs, b * obsDim);
    trace.set(flattenTrace(c.trace), b * maxSeqLen * traceDim);
    traceLens[b] = BigInt(c.seq_len);
  }
  return { obs, trace, traceLens };
}

async function benchCase(session, batchSize, warmup, iters, seqLenFilter) {
  const { obs, trace, traceLens } = makeBatchData(batchSize, seqLenFilter);
  const runOnce = async () => {
    const feeds = {
      [spec.io.state_input]: new ort.Tensor("float32", obs, [batchSize, obsDim]),
      [spec.io.trace_input]: new ort.Tensor("float32", trace, [batchSize, maxSeqLen, traceDim]),
    };
    if (spec.io.trace_len_input) {
      feeds[spec.io.trace_len_input] = new ort.Tensor("int64", traceLens, [batchSize]);
    }
    const out = await session.run(feeds);
    // Touch output length so dead-code elimination can't skip anything
    if (out[spec.io.policy_output].data.length !== batchSize * numActions) {
      throw new Error("Unexpected policy output length");
    }
    return out;
  };

  for (let i = 0; i < warmup; i++) await runOnce();

  const times = [];
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now();
    await runOnce();
    times.push(performance.now() - t0);
  }
  return stats(times);
}

console.log("=== hanamikoji-web ORT Single-Threaded WASM Benchmark (Node) ===");
console.log(`Node: ${process.version}`);
console.log(`Model: ${spec.id} (${(onnxBytes.length / 1024).toFixed(1)} KB)`);
console.log(`SHA-256: ${sha256}`);
console.log(`WASM: ort-wasm-simd-threaded.wasm (${wasmSizeMB.toFixed(2)} MB raw)`);

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = path.join(rootDir, "public", "ort") + "/";

const tCreate0 = performance.now();
const session = await ort.InferenceSession.create(onnxBytes, {
  executionProviders: ["wasm"],
  graphOptimizationLevel: "all",
});
const createMs = performance.now() - tCreate0;

console.log(`Inputs:  ${session.inputNames.join(", ")}`);
console.log(`Outputs: ${session.outputNames.join(", ")}`);
console.log(`Cold session create: ${createMs.toFixed(1)} ms`);

// Verify parity on model_io.json
let maxLogitDiff = 0;
let maxValDiff = 0;
for (const c of modelIo.cases) {
  const obs = Float32Array.from(c.obs);
  const trace = flattenTrace(c.trace);
  const feeds = {
    [spec.io.state_input]: new ort.Tensor("float32", obs, [1, obsDim]),
    [spec.io.trace_input]: new ort.Tensor("float32", trace, [1, maxSeqLen, traceDim]),
  };
  if (spec.io.trace_len_input) {
    feeds[spec.io.trace_len_input] = new ort.Tensor("int64", BigInt64Array.from([BigInt(c.seq_len)]), [1]);
  }
  const out = await session.run(feeds);
  const logits = out[spec.io.policy_output].data;
  const val = out[spec.io.value_output].data[0];
  for (let i = 0; i < numActions; i++) {
    maxLogitDiff = Math.max(maxLogitDiff, Math.abs(logits[i] - c.policy_logits[i]));
  }
  maxValDiff = Math.max(maxValDiff, Math.abs(val - c.value));
}
console.log(`Parity (batch=1): maxLogitDiff=${maxLogitDiff.toExponential(2)} maxValDiff=${maxValDiff.toExponential(2)}`);

console.log("\n--- Batch Scaling (mixed fixture traces, padded max_seq_len=17) ---");
console.log("batch | warmup | iters |   p50 ms |   p95 ms |  mean ms | ms/sample | evals/sec");
const configs = [
  { batch: 1, warmup: 20, iters: 200 },
  { batch: 8, warmup: 10, iters: 100 },
  { batch: 16, warmup: 10, iters: 80 },
  { batch: 32, warmup: 8, iters: 60 },
  { batch: 128, warmup: 5, iters: 25 },
  { batch: 256, warmup: 3, iters: 15 },
];

const results = new Map();
for (const cfg of configs) {
  try {
    const s = await benchCase(session, cfg.batch, cfg.warmup, cfg.iters);
    results.set(cfg.batch, s);
    const msPerSample = s.p50 / cfg.batch;
    const evalsPerSec = (cfg.batch * 1000) / s.p50;
    console.log(
      `${String(cfg.batch).padStart(5)} | ${String(cfg.warmup).padStart(6)} | ${String(cfg.iters).padStart(5)} | ${s.p50.toFixed(3).padStart(8)} | ${s.p95.toFixed(3).padStart(8)} | ${s.mean.toFixed(3).padStart(8)} | ${msPerSample.toFixed(4).padStart(9)} | ${evalsPerSec.toFixed(0).padStart(9)}`
    );
  } catch (err) {
    console.log(`${String(cfg.batch).padStart(5)} | FAILED: ${err instanceof Error ? err.message : err}`);
  }
}

console.log("\n--- seq_len Sensitivity (batch=1) ---");
for (const sl of [0, 1, 10, 17]) {
  const s = await benchCase(session, 1, 15, 120, sl);
  console.log(`seq_len=${String(sl).padStart(2)}: p50=${s.p50.toFixed(3)} ms, p95=${s.p95.toFixed(3)} ms`);
}

console.log("\n--- Projected Move Time (NN eval only, excludes MCTS/PBS JS overhead) ---");
const b1 = results.get(1);
const b8 = results.get(8);
const b16 = results.get(16);
const b128 = results.get(128);
const b256 = results.get(256);

if (b1) {
  console.log(`200 sims @ batch=1:    ${(200 * b1.p50).toFixed(1)} ms`);
  console.log(`600 sims @ batch=1:    ${(600 * b1.p50).toFixed(1)} ms`);
}
if (b8) {
  console.log(`200 sims @ batch=8:    ${(Math.ceil(200 / 8) * b8.p50).toFixed(1)} ms`);
  console.log(`600 sims @ batch=8:    ${(Math.ceil(600 / 8) * b8.p50).toFixed(1)} ms`);
}
if (b16) {
  console.log(`200 sims @ batch=16:   ${(Math.ceil(200 / 16) * b16.p50).toFixed(1)} ms`);
  console.log(`600 sims @ batch=16:   ${(Math.ceil(600 / 16) * b16.p50).toFixed(1)} ms`);
}
if (b128) {
  console.log(`full_chain 5 steps x 128: ${(5 * b128.p50).toFixed(1)} ms`);
}
if (b256) {
  console.log(`full_chain 5 steps x 256: ${(5 * b256.p50).toFixed(1)} ms`);
}

await session.release();
