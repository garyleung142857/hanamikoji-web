import type * as Ort from "onnxruntime-web";

export const SUPPORTED_OBS_DIMS: Record<string, number> = {
  v2_80d: 80,
};

export const SUPPORTED_TRACE_DIMS: Record<string, number> = {
  v2_20d: 20,
  none: 0,
};

export const SUPPORTED_ACTION_MAP_SIZES: Record<string, number> = {
  v2_508: 508,
};

export interface ModelIOContract {
  state_input: string;
  trace_input: string | null;
  trace_len_input?: string | null;
  policy_output: string;
  value_output: string;
}

export interface ModelSpec {
  id: string;
  label: string;
  onnx_path: string;
  dtype: "fp32" | "fp16";
  obs_version: string;
  trace_version: string;
  action_map_id: string;
  max_seq_len: number;
  io: ModelIOContract;
  default_belief_mode: "full_chain" | "exact_uniform";
  default_sims: number;
  use_response_mask: boolean;
  source_commit: string;
  sha256: string | null;
  status?: string;
}

export interface ModelRegistry {
  models: ModelSpec[];
}

export interface ValidatedDims {
  obsDim: number;
  traceDim: number;
  numActions: number;
}

export interface EvalResult {
  logits: Float32Array;
  value: number;
}

export interface EvalBatchResult {
  logits: Float32Array;
  values: Float32Array;
}

export interface ModelRunner {
  readonly spec: ModelSpec;
  readonly dims: ValidatedDims;
  eval(obs: Float32Array, trace?: Float32Array, seqLen?: number): Promise<EvalResult>;
  evalBatch(
    obsBatch: Float32Array,
    traceBatch: Float32Array | undefined,
    n: number,
    traceLens?: Int32Array | ArrayLike<number>
  ): Promise<EvalBatchResult>;
  dispose(): Promise<void>;
}

export function validateModelSpec(spec: ModelSpec): ValidatedDims {
  const obsDim = SUPPORTED_OBS_DIMS[spec.obs_version];
  if (obsDim === undefined) {
    throw new Error(`Unsupported obs_version "${spec.obs_version}" for model "${spec.id}"`);
  }

  const traceDim = SUPPORTED_TRACE_DIMS[spec.trace_version];
  if (traceDim === undefined) {
    throw new Error(`Unsupported trace_version "${spec.trace_version}" for model "${spec.id}"`);
  }

  const numActions = SUPPORTED_ACTION_MAP_SIZES[spec.action_map_id];
  if (numActions === undefined) {
    throw new Error(`Unsupported action_map_id "${spec.action_map_id}" for model "${spec.id}"`);
  }

  if (spec.trace_version === "none") {
    if (spec.io.trace_input !== null) {
      throw new Error(
        `Model "${spec.id}" has trace_version="none" but io.trace_input is "${spec.io.trace_input}" (expected null)`
      );
    }
  } else {
    if (!spec.io.trace_input) {
      throw new Error(
        `Model "${spec.id}" has trace_version="${spec.trace_version}" but io.trace_input is null/empty`
      );
    }
    if (!Number.isInteger(spec.max_seq_len) || spec.max_seq_len <= 0) {
      throw new Error(
        `Model "${spec.id}" has invalid max_seq_len=${spec.max_seq_len}`
      );
    }
  }

  return { obsDim, traceDim, numActions };
}

export interface CreateOrtModelRunnerOptions {
  ort: typeof Ort;
  spec: ModelSpec;
  modelSource: string | Uint8Array;
  wasmPaths?: string | Ort.Env.WasmPrefixOrFilePaths;
  graphOptimizationLevel?: Ort.InferenceSession.SessionOptions["graphOptimizationLevel"];
  numThreads?: number;
}

export async function createOrtModelRunner(
  options: CreateOrtModelRunnerOptions
): Promise<ModelRunner> {
  const { ort, spec, modelSource, wasmPaths, graphOptimizationLevel = "all", numThreads = 1 } =
    options;

  const dims = validateModelSpec(spec);
  const { obsDim, traceDim, numActions } = dims;
  const maxSeqLen = spec.max_seq_len;
  const traceFlatPerSample = maxSeqLen * traceDim;

  ort.env.wasm.numThreads = numThreads;
  ort.env.wasm.proxy = false;
  if (wasmPaths !== undefined) {
    ort.env.wasm.wasmPaths = wasmPaths;
  }

  const sessionOptions: Ort.InferenceSession.SessionOptions = {
    executionProviders: ["wasm"],
    graphOptimizationLevel,
  };

  const session =
    typeof modelSource === "string"
      ? await ort.InferenceSession.create(modelSource, sessionOptions)
      : await ort.InferenceSession.create(modelSource, sessionOptions);

  // Reusable scratch buffers for batch=1 calls (and growable for evalBatch).
  const singleObsBuf = new Float32Array(obsDim);
  const singleTraceBuf = traceDim > 0 ? new Float32Array(traceFlatPerSample) : undefined;
  const singleTraceLenBuf = spec.io.trace_len_input ? new BigInt64Array(1) : undefined;
  let batchObsBuf = new Float32Array(obsDim);
  let batchTraceBuf = traceDim > 0 ? new Float32Array(traceFlatPerSample) : undefined;
  let batchTraceLenBuf = spec.io.trace_len_input ? new BigInt64Array(1) : undefined;

  let disposed = false;

  const assertAlive = () => {
    if (disposed) {
      throw new Error(`ModelRunner for "${spec.id}" has already been disposed`);
    }
  };

  const packSingleTrace = (trace?: Float32Array, seqLen?: number): Float32Array => {
    const buf = singleTraceBuf!;
    buf.fill(0);
    if (!trace || trace.length === 0) {
      return buf;
    }
    const maxLen = buf.length;
    if (seqLen !== undefined) {
      if (seqLen < 0 || seqLen > maxSeqLen) {
        throw new Error(`Invalid seqLen=${seqLen} (expected 0..${maxSeqLen})`);
      }
      const copyLen = seqLen * traceDim;
      if (trace.length < copyLen) {
        throw new Error(`trace length ${trace.length} < seqLen * traceDim (${copyLen})`);
      }
      buf.set(trace.subarray(0, copyLen), 0);
    } else if (trace.length <= maxLen && trace.length % traceDim === 0) {
      buf.set(trace, 0);
    } else {
      throw new Error(
        `trace length ${trace.length} is incompatible with max_seq_len=${maxSeqLen}, traceDim=${traceDim}`
      );
    }
    return buf;
  };

  return {
    spec,
    dims,

    async eval(obs: Float32Array, trace?: Float32Array, seqLen?: number): Promise<EvalResult> {
      assertAlive();
      if (obs.length !== obsDim) {
        throw new Error(`Expected obs length ${obsDim}, got ${obs.length}`);
      }
      singleObsBuf.set(obs, 0);

      const feeds: Record<string, Ort.Tensor> = {
        [spec.io.state_input]: new ort.Tensor("float32", singleObsBuf, [1, obsDim]),
      };
      if (spec.io.trace_input !== null) {
        const packed = packSingleTrace(trace, seqLen);
        feeds[spec.io.trace_input] = new ort.Tensor("float32", packed, [1, maxSeqLen, traceDim]);
        if (spec.io.trace_len_input) {
          const resolvedLen =
            seqLen !== undefined ? seqLen : trace ? Math.min(maxSeqLen, trace.length / traceDim) : 0;
          singleTraceLenBuf![0] = BigInt(resolvedLen);
          feeds[spec.io.trace_len_input] = new ort.Tensor("int64", singleTraceLenBuf!, [1]);
        }
      }

      const outputs = await session.run(feeds);
      const policyData = outputs[spec.io.policy_output].data as Float32Array;
      const valueData = outputs[spec.io.value_output].data as Float32Array;

      if (policyData.length !== numActions) {
        throw new Error(`Expected ${numActions} policy logits, got ${policyData.length}`);
      }

      return {
        logits: Float32Array.from(policyData),
        value: valueData[0],
      };
    },

    async evalBatch(
      obsBatch: Float32Array,
      traceBatch: Float32Array | undefined,
      n: number,
      traceLens?: Int32Array | ArrayLike<number>
    ): Promise<EvalBatchResult> {
      assertAlive();
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(`Invalid batch size n=${n}`);
      }
      const obsNeeded = n * obsDim;
      if (obsBatch.length !== obsNeeded) {
        throw new Error(`Expected obsBatch length ${obsNeeded}, got ${obsBatch.length}`);
      }
      if (batchObsBuf.length < obsNeeded) {
        batchObsBuf = new Float32Array(obsNeeded);
      }
      batchObsBuf.set(obsBatch, 0);
      const obsView =
        batchObsBuf.length === obsNeeded ? batchObsBuf : batchObsBuf.subarray(0, obsNeeded);

      const feeds: Record<string, Ort.Tensor> = {
        [spec.io.state_input]: new ort.Tensor("float32", obsView, [n, obsDim]),
      };

      if (spec.io.trace_input !== null) {
        const traceNeeded = n * traceFlatPerSample;
        if (!traceBatch) {
          if (batchTraceBuf!.length < traceNeeded) {
            batchTraceBuf = new Float32Array(traceNeeded);
          }
          batchTraceBuf!.fill(0, 0, traceNeeded);
        } else {
          if (traceBatch.length !== traceNeeded) {
            throw new Error(`Expected traceBatch length ${traceNeeded}, got ${traceBatch.length}`);
          }
          if (batchTraceBuf!.length < traceNeeded) {
            batchTraceBuf = new Float32Array(traceNeeded);
          }
          batchTraceBuf!.set(traceBatch, 0);
        }
        const traceView =
          batchTraceBuf!.length === traceNeeded
            ? batchTraceBuf!
            : batchTraceBuf!.subarray(0, traceNeeded);
        feeds[spec.io.trace_input] = new ort.Tensor("float32", traceView, [n, maxSeqLen, traceDim]);
        if (spec.io.trace_len_input) {
          if (batchTraceLenBuf!.length < n) {
            batchTraceLenBuf = new BigInt64Array(n);
          }
          if (traceLens) {
            if (traceLens.length !== n) {
              throw new Error(`Expected traceLens length ${n}, got ${traceLens.length}`);
            }
            for (let i = 0; i < n; i++) {
              const len = traceLens[i];
              if (len < 0 || len > maxSeqLen) {
                throw new Error(`Invalid traceLens[${i}]=${len} (expected 0..${maxSeqLen})`);
              }
              batchTraceLenBuf![i] = BigInt(len);
            }
          } else {
            const fallback = traceBatch ? BigInt(maxSeqLen) : 0n;
            batchTraceLenBuf!.fill(fallback, 0, n);
          }
          const lenView =
            batchTraceLenBuf!.length === n ? batchTraceLenBuf! : batchTraceLenBuf!.subarray(0, n);
          feeds[spec.io.trace_len_input] = new ort.Tensor("int64", lenView, [n]);
        }
      }

      const outputs = await session.run(feeds);
      const policyData = outputs[spec.io.policy_output].data as Float32Array;
      const valueData = outputs[spec.io.value_output].data as Float32Array;

      if (policyData.length !== n * numActions) {
        throw new Error(`Expected ${n * numActions} policy logits, got ${policyData.length}`);
      }
      if (valueData.length !== n) {
        throw new Error(`Expected ${n} values, got ${valueData.length}`);
      }

      return {
        logits: Float32Array.from(policyData),
        values: Float32Array.from(valueData),
      };
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      await session.release();
    },
  };
}
