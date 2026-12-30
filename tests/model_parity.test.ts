import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as ort from "onnxruntime-web";
import {
  createOrtModelRunner,
  type ModelRegistry,
  type ModelSpec,
  validateModelSpec,
} from "../src/ai/modelRunner";

const rootDir = path.resolve(import.meta.dirname, "..");
const registryPath = path.join(rootDir, "public", "models", "registry.json");
const actionMapPath = path.join(rootDir, "public", "models", "action_maps", "v2_508.json");
const modelIoPath = path.join(rootDir, "tests", "fixtures", "model_io.json");

const registry = JSON.parse(readFileSync(registryPath, "utf-8")) as ModelRegistry;
const spec: ModelSpec = registry.models[0];
const onnxPath = path.join(rootDir, "public", spec.onnx_path);
const hasOnnx = existsSync(onnxPath);

interface ModelIOCase {
  name: string;
  seq_len: number;
  obs: number[];
  trace: number[][];
  policy_logits: number[];
  value: number;
}

interface ModelIOFixture {
  schema_version: number;
  obs_version: string;
  trace_version: string;
  action_map_id: string;
  max_seq_len: number;
  cases: ModelIOCase[];
}

function flattenTrace(trace: number[][], maxSeqLen: number, traceDim: number): Float32Array {
  const out = new Float32Array(maxSeqLen * traceDim);
  for (let t = 0; t < Math.min(trace.length, maxSeqLen); t++) {
    const row = trace[t];
    for (let d = 0; d < traceDim; d++) {
      out[t * traceDim + d] = row[d];
    }
  }
  return out;
}

describe("model registry and action map", () => {
  it("loads valid v2_508 action map with 508 entries", () => {
    const actionMapFile = JSON.parse(readFileSync(actionMapPath, "utf-8")) as {
      id: string;
      num_actions: number;
      actions: string[];
    };
    expect(actionMapFile.id).toBe("v2_508");
    expect(actionMapFile.num_actions).toBe(508);
    expect(actionMapFile.actions).toHaveLength(508);
    expect(new Set(actionMapFile.actions).size).toBe(508);
  });

  it("validates registry entry and rejects mismatched contracts", () => {
    expect(validateModelSpec(spec)).toEqual({ obsDim: 80, traceDim: 20, numActions: 508 });

    expect(() => validateModelSpec({ ...spec, obs_version: "v99_999d" })).toThrow(/obs_version/);
    expect(() => validateModelSpec({ ...spec, trace_version: "v99_10d" })).toThrow(/trace_version/);
    expect(() => validateModelSpec({ ...spec, action_map_id: "v99_999" })).toThrow(
      /action_map_id/
    );
    expect(() =>
      validateModelSpec({
        ...spec,
        trace_version: "none",
        io: { ...spec.io, trace_input: "trace" },
      })
    ).toThrow(/trace_input/);

    expect(
      validateModelSpec({
        ...spec,
        trace_version: "none",
        io: { ...spec.io, trace_input: null },
      })
    ).toEqual({ obsDim: 80, traceDim: 0, numActions: 508 });
  });
});

describe.skipIf(!hasOnnx)("ONNX fp32 parity against PyTorch model_io.json", () => {
  it("matches batch=1 and batch=N within 1e-5", async () => {
    const fixture = JSON.parse(readFileSync(modelIoPath, "utf-8")) as ModelIOFixture;
    expect(fixture.obs_version).toBe(spec.obs_version);
    expect(fixture.trace_version).toBe(spec.trace_version);
    expect(fixture.action_map_id).toBe(spec.action_map_id);
    expect(fixture.max_seq_len).toBe(spec.max_seq_len);

    const modelBytes = new Uint8Array(readFileSync(onnxPath));
    const runner = await createOrtModelRunner({
      ort,
      spec,
      modelSource: modelBytes,
      wasmPaths: path.join(rootDir, "public", "ort") + "/",
      numThreads: 1,
    });

    try {
      let maxLogitDiff = 0;
      let maxValueDiff = 0;

      // batch=1 checks across all fixture cases (includes seq_len=0,1,10,17)
      for (const c of fixture.cases) {
        const obs = Float32Array.from(c.obs);
        const trace = flattenTrace(c.trace, spec.max_seq_len, runner.dims.traceDim);
        const res = await runner.eval(obs, trace, c.seq_len);

        for (let i = 0; i < runner.dims.numActions; i++) {
          maxLogitDiff = Math.max(maxLogitDiff, Math.abs(res.logits[i] - c.policy_logits[i]));
        }
        maxValueDiff = Math.max(maxValueDiff, Math.abs(res.value - c.value));
      }

      expect(maxLogitDiff).toBeLessThan(1e-5);
      expect(maxValueDiff).toBeLessThan(1e-5);

      // batched check (N = fixture.cases.length) verifies dynamic batch axis
      const n = fixture.cases.length;
      const obsBatch = new Float32Array(n * runner.dims.obsDim);
      const traceBatch = new Float32Array(n * spec.max_seq_len * runner.dims.traceDim);
      const traceLens = new Int32Array(n);
      for (let b = 0; b < n; b++) {
        const c = fixture.cases[b];
        obsBatch.set(c.obs, b * runner.dims.obsDim);
        traceBatch.set(
          flattenTrace(c.trace, spec.max_seq_len, runner.dims.traceDim),
          b * spec.max_seq_len * runner.dims.traceDim
        );
        traceLens[b] = c.seq_len;
      }

      const batchRes = await runner.evalBatch(obsBatch, traceBatch, n, traceLens);
      let maxBatchLogitDiff = 0;
      let maxBatchValueDiff = 0;
      for (let b = 0; b < n; b++) {
        const c = fixture.cases[b];
        const offset = b * runner.dims.numActions;
        for (let i = 0; i < runner.dims.numActions; i++) {
          maxBatchLogitDiff = Math.max(
            maxBatchLogitDiff,
            Math.abs(batchRes.logits[offset + i] - c.policy_logits[i])
          );
        }
        maxBatchValueDiff = Math.max(maxBatchValueDiff, Math.abs(batchRes.values[b] - c.value));
      }

      expect(maxBatchLogitDiff).toBeLessThan(1e-5);
      expect(maxBatchValueDiff).toBeLessThan(1e-5);
    } finally {
      await runner.dispose();
    }
  });
});
