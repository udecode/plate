/**
 * Client-side PenGPT handwriting synthesis engine (6 MB Apache-2.0 model).
 *
 * Adapted from Sam Greydanus's PenGPT browser runtime and ScribeTokenizer
 * (https://github.com/greydanus/pengpt, Copyright 2026 Sam Greydanus,
 * Licensed under the Apache License, Version 2.0).
 *
 * Modifications for Plate Ink:
 * - Ported to strict TypeScript without DOM dependencies so it runs in both
 *   Web Workers and headless unit tests.
 * - Added client-side live stroke normalization, word segmentation, and
 *   ScribeTokenizer BPE encoding so users can clone their own handwriting
 *   directly from strokes drawn on `platejs/ink` without a server or photo.
 */

import {
  accelerateMatrices,
  addInPlace,
  attend,
  dequantizeRow,
  headnorm,
  matvec,
  mulberry32,
  type QuantizedMatrix,
  rms,
  rotate,
  type SimdExports,
  yieldTurn,
} from './pengpt-math';
import { asFloat32, asInt8, type NpyArray, parseNpz } from './pengpt-npz';
import {
  buildTokenPaths,
  decodeWordTokens,
  encodeNormalizedWordTokens,
  encodeSampleWords,
  N_BASE,
  type PenPoint,
  type PenStroke,
  type PenStyleSample,
  type PenWord,
} from './pengpt-strokes';

export type { NpyArray, PenPoint, PenStroke, PenStyleSample, PenWord };
export { encodeNormalizedWordTokens, encodeSampleWords, parseNpz };

export type PenWriteOptions = Readonly<{
  nAtATime?: number;
  sample?: PenStyleSample | null;
  seed?: number;
  temperature?: number;
  text: string;
  topK?: number | null;
  writer?: string;
}>;

type LayerWeights = Readonly<{
  attnKv: QuantizedMatrix;
  attnKNorm: Float32Array;
  attnProj: QuantizedMatrix;
  attnQ: QuantizedMatrix;
  attnQNorm: Float32Array;
  crossKv: QuantizedMatrix;
  crossKNorm: Float32Array;
  crossProj: QuantizedMatrix;
  crossQ: QuantizedMatrix;
  crossQNorm: Float32Array;
  fc: QuantizedMatrix;
  fcOut: QuantizedMatrix;
}>;

type PenMeta = Readonly<{
  bands?: number;
  block_size: number;
  format?: number;
  grid: number;
  hint?: number;
  label_drop?: number;
  max_seq_length: number;
  max_text_length: number;
  n_head: number;
  n_layer: number;
  pen_rotary?: boolean;
  text_end?: boolean;
  vector?: number;
}>;

const FORMAT = 2;

const textEncoder = new TextEncoder();

/**
 * Pure TypeScript / WebAssembly SIMD PenGPT handwriting synthesizer.
 */
export class PenEngine {
  readonly bands: number;
  readonly blockSize: number;
  readonly C: number;
  readonly deltas: ReadonlyArray<readonly [number, number]>;
  readonly fast: boolean;
  readonly grid: number;
  readonly hd: number;
  readonly hint: number;
  readonly labelDrop: number;
  readonly maxSeqLength: number;
  readonly maxTextLength: number;
  readonly merges: Int16Array | Int32Array;
  readonly nHead: number;
  readonly nLayer: number;
  readonly paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  readonly penRotary: boolean;
  readonly textEnd: boolean;
  readonly writers: readonly string[];

  private readonly BOS: number;
  private readonly END: number;
  private readonly PAD: number;
  private readonly WORD: number;
  private readonly ctxEmb: QuantizedMatrix;
  private readonly ctxPosEmb: QuantizedMatrix;
  private readonly freq: Float32Array;
  private readonly headWeight: QuantizedMatrix;
  private readonly inv: Float32Array;
  private readonly layers: readonly LayerWeights[];
  private readonly matrices: QuantizedMatrix[];
  private readonly penFreq: Float32Array;
  private readonly penPosProj: QuantizedMatrix | null;
  private readonly residScale: Float32Array;
  private readonly seqFreq: Float32Array;
  private simd: SimdExports | null = null;
  private readonly tokEmb: QuantizedMatrix;
  private readonly writerEmb: QuantizedMatrix;
  private readonly x0Scale: Float32Array;

  static async fromBuffer(buffer: ArrayBuffer): Promise<PenEngine> {
    const tensors = await parseNpz(buffer);
    const engine = new PenEngine(tensors);

    await engine.tryAccelerate();

    return engine;
  }

  constructor(z: Record<string, NpyArray>) {
    const metaRaw = z.meta?.data[0];

    if (typeof metaRaw !== 'string') {
      throw new Error('PenGPT model archive is missing meta JSON');
    }

    const meta = JSON.parse(metaRaw) as PenMeta;
    const format = meta.format ?? 1;

    if (format > FORMAT) {
      throw new Error(
        `Model format ${format} is newer than supported format ${FORMAT}`
      );
    }

    const matrices: QuantizedMatrix[] = [];
    const quantMap = new Map<string, QuantizedMatrix>();
    const vecMap = new Map<string, Float32Array>();

    for (const [key, entry] of Object.entries(z)) {
      if (
        key === 'meta' ||
        key === 'merges' ||
        key === 'writers' ||
        key.endsWith('.scale')
      ) {
        continue;
      }
      if (entry.shape.length === 2) {
        const scaleEntry = z[`${key}.scale`];

        if (!scaleEntry) {
          throw new Error(`Missing scale tensor for ${key}`);
        }
        const matrix: QuantizedMatrix = {
          c: entry.shape[1],
          q: asInt8(entry, key),
          r: entry.shape[0],
          s: asFloat32(scaleEntry, `${key}.scale`),
        };

        quantMap.set(key, matrix);
        matrices.push(matrix);
      } else {
        vecMap.set(key, asFloat32(entry, key));
      }
    }

    const needMatrix = (key: string): QuantizedMatrix => {
      const found = quantMap.get(key);

      if (!found) throw new Error(`Missing matrix weight: ${key}`);

      return found;
    };
    const needVec = (key: string): Float32Array => {
      const found = vecMap.get(key);

      if (!found) throw new Error(`Missing vector weight: ${key}`);

      return found;
    };

    const writersEntry = z.writers;

    if (!writersEntry || !Array.isArray(writersEntry.data)) {
      throw new Error('Missing writers string table');
    }
    this.writers = writersEntry.data as readonly string[];

    const mergesData = z.merges?.data;

    if (
      !(mergesData instanceof Int16Array) &&
      !(mergesData instanceof Int32Array)
    ) {
      throw new Error('Missing integer merges table');
    }
    this.merges = mergesData;

    this.bands = meta.bands ?? 0;
    this.blockSize = meta.block_size;
    this.grid = meta.grid;
    this.hint = meta.hint ?? 0;
    this.labelDrop = meta.label_drop ?? 0;
    this.maxSeqLength = meta.max_seq_length;
    this.maxTextLength = meta.max_text_length;
    this.nHead = meta.n_head;
    this.nLayer = meta.n_layer;
    this.penRotary = Boolean(meta.pen_rotary);
    this.textEnd = Boolean(meta.text_end);

    const n = N_BASE + mergesData.length / 3;

    this.PAD = n;
    this.END = n + 1;
    this.WORD = n + 2;
    this.BOS = n + 3;

    const { deltas, paths } = buildTokenPaths(mergesData);

    this.paths = paths;
    this.deltas = deltas;

    this.matrices = matrices;
    this.tokEmb = needMatrix('tok_emb.weight');
    this.writerEmb = needMatrix('writer_emb.weight');
    this.ctxEmb = needMatrix('ctx_emb.weight');
    this.ctxPosEmb = needMatrix('ctx_pos_emb.weight');
    this.headWeight = needMatrix('head.weight');
    this.penPosProj = quantMap.get('pen_pos_proj.weight') ?? null;
    this.residScale = needVec('resid_scale');
    this.x0Scale = needVec('x0_scale');

    this.C = this.tokEmb.c;
    this.hd = this.C / this.nHead;

    const half = this.hd / 2;
    const nq = this.hd >> 2;
    const mq = (half - nq) >> 1;

    this.freq = Float32Array.from(
      { length: this.bands },
      (_, k) => Math.PI / 2 ** (k + 1)
    );
    this.inv = Float32Array.from(
      { length: half },
      (_, d) => 10_000 ** -((2 * d) / this.hd)
    );
    this.seqFreq = Float32Array.from(
      { length: nq },
      (_, k) => 10_000 ** -(k / nq)
    );
    this.penFreq = Float32Array.from(
      { length: mq },
      (_, k) => (2 * Math.PI) / (4 * 128 ** (k / Math.max(mq - 1, 1)))
    );

    this.layers = Array.from({ length: this.nLayer }, (_, i): LayerWeights => {
      const p = `blocks.${i}.`;

      return {
        attnKNorm: needVec(`${p}attn.k_norm.weight`),
        attnKv: needMatrix(`${p}attn.kv.weight`),
        attnProj: needMatrix(`${p}attn.proj.weight`),
        attnQ: needMatrix(`${p}attn.q.weight`),
        attnQNorm: needVec(`${p}attn.q_norm.weight`),
        crossKNorm: needVec(`${p}cross_attn.k_norm.weight`),
        crossKv: needMatrix(`${p}cross_attn.kv.weight`),
        crossProj: needMatrix(`${p}cross_attn.proj.weight`),
        crossQ: needMatrix(`${p}cross_attn.q.weight`),
        crossQNorm: needVec(`${p}cross_attn.q_norm.weight`),
        fc: needMatrix(`${p}fc.weight`),
        fcOut: needMatrix(`${p}fc_out.weight`),
      };
    });

    this.fast = false;
  }

  private async tryAccelerate(): Promise<void> {
    const simd = await accelerateMatrices(this.matrices);

    this.simd = simd;
    if (simd) {
      (this as { fast: boolean }).fast = true;
    }
  }

  private styleVector(writer: string): Float32Array {
    const idx = this.writers.indexOf(writer);

    return dequantizeRow(this.simd, this.writerEmb, Math.max(idx, 0));
  }

  private rotary(
    t: number,
    px: number,
    py: number
  ): [Float32Array, Float32Array] {
    const half = this.hd / 2;
    const cos = new Float32Array(half);
    const sin = new Float32Array(half);
    const nq = this.seqFreq.length;
    const mq = this.penFreq.length;

    for (let d = 0; d < half; d += 1) {
      const angle = this.penRotary
        ? d < nq
          ? t * this.seqFreq[d]
          : d < nq + mq
            ? px * this.penFreq[d - nq]
            : py * this.penFreq[d - nq - mq]
        : t * this.inv[d];

      cos[d] = Math.cos(angle);
      sin[d] = Math.sin(angle);
    }

    return [cos, sin];
  }

  private buildContext(text: string, styleVec: Float32Array) {
    const { C } = this;
    const H = this.nHead;
    const rows: Float32Array[] = [rms(styleVec)];
    const bytes = textEncoder.encode(text);
    const limit = this.maxTextLength - 4 * (this.hint ? 1 : 0);
    const ids: number[] = [];

    for (let i = 0; i < Math.min(bytes.length, limit); i += 1) {
      ids.push(bytes[i] + 1);
    }
    if (this.textEnd) ids.push(257);

    for (const [k, id] of ids.entries()) {
      const e = dequantizeRow(this.simd, this.ctxEmb, id);

      addInPlace(e, dequantizeRow(this.simd, this.ctxPosEmb, k));
      rows.push(rms(e));
    }

    return this.layers.map((layer) => {
      const K = new Float32Array(rows.length * C);
      const V = new Float32Array(rows.length * C);

      for (const [j, c] of rows.entries()) {
        const kv = matvec(this.simd, layer.crossKv, c);

        K.set(headnorm(kv.subarray(0, C), layer.crossKNorm, H), j * C);
        V.set(kv.subarray(C), j * C);
      }

      return { K, V, n: rows.length };
    });
  }

  private generateTokens(
    text: string,
    writer: string,
    prefix: ReadonlyArray<readonly number[]>,
    temperature: number,
    topK: number | null,
    rng: () => number
  ): number[][] {
    const { C } = this;
    const H = this.nHead;
    const styleVec = this.styleVector(writer);
    const seq: number[] = [this.BOS];

    for (const wordTokens of prefix) {
      for (const token of wordTokens) seq.push(token);
      seq.push(this.WORD, this.WORD);
    }

    const given = seq.length;
    const maxLen = Math.min(this.maxSeqLength, this.blockSize);
    const cross = this.buildContext(text, styleVec);
    const K = this.layers.map(() => new Float32Array(maxLen * C));
    const V = this.layers.map(() => new Float32Array(maxLen * C));
    const feats = new Float32Array(4 * this.bands);
    const generated: number[] = [];
    let px = 0;
    let py = 0;

    for (let t = 0; t < maxLen - 1; t += 1) {
      const token = seq[t];

      px += this.deltas[token][0];
      py += this.deltas[token][1];

      const e = dequantizeRow(this.simd, this.tokEmb, token);

      if (this.bands > 0 && this.penPosProj) {
        const B = this.bands;

        for (let k = 0; k < B; k += 1) {
          feats[k] = Math.sin(px * this.freq[k]);
          feats[B + k] = Math.cos(px * this.freq[k]);
          feats[2 * B + k] = Math.sin(py * this.freq[k]);
          feats[3 * B + k] = Math.cos(py * this.freq[k]);
        }
        addInPlace(e, matvec(this.simd, this.penPosProj, feats));
      }

      const x0 = rms(e);
      const [cos, sin] = this.rotary(t, px, py);
      const x = x0.slice();

      for (let i = 0; i < this.nLayer; i += 1) {
        const layer = this.layers[i];
        const a0 = this.residScale[i];
        const b0 = this.x0Scale[i];

        for (let d = 0; d < C; d += 1) x[d] = a0 * x[d] + b0 * x0[d];

        const a = rms(x);
        const kv = matvec(this.simd, layer.attnKv, a);
        const q = headnorm(
          matvec(this.simd, layer.attnQ, a),
          layer.attnQNorm,
          H
        );
        const k = headnorm(kv.subarray(0, C), layer.attnKNorm, H);

        rotate(q, cos, sin, H);
        rotate(k, cos, sin, H);
        K[i].set(k, t * C);
        V[i].set(kv.subarray(C), t * C);
        addInPlace(
          x,
          matvec(this.simd, layer.attnProj, attend(q, K[i], V[i], t + 1, H))
        );

        const cq = headnorm(
          matvec(this.simd, layer.crossQ, rms(x)),
          layer.crossQNorm,
          H
        );
        const told = cross[i];

        addInPlace(
          x,
          matvec(
            this.simd,
            layer.crossProj,
            attend(cq, told.K, told.V, told.n, H)
          )
        );

        const h = matvec(this.simd, layer.fc, rms(x));

        for (let d = 0; d < h.length; d += 1) {
          const relu = h[d] > 0 ? h[d] : 0;

          h[d] = relu * relu;
        }
        addInPlace(x, matvec(this.simd, layer.fcOut, h));
      }

      if (t < given - 1) continue;

      const logits = matvec(this.simd, this.headWeight, rms(x));
      let top = Number.NEGATIVE_INFINITY;

      for (let i = 0; i < logits.length; i += 1) {
        const capped = 15 * Math.tanh(logits[i] / 15);

        logits[i] = capped;
        if (capped > top) top = capped;
      }

      let next = 0;

      if (temperature > 0) {
        const floor = topK
          ? Float32Array.from(logits).sort()[logits.length - topK]
          : Number.NEGATIVE_INFINITY;
        let scaledTop = Number.NEGATIVE_INFINITY;
        let total = 0;

        for (let i = 0; i < logits.length; i += 1) {
          const val =
            logits[i] < floor
              ? Number.NEGATIVE_INFINITY
              : logits[i] / temperature;

          logits[i] = val;
          if (val > scaledTop) scaledTop = val;
        }
        for (let i = 0; i < logits.length; i += 1) {
          logits[i] = Math.exp(logits[i] - scaledTop);
          total += logits[i];
        }
        let u = rng() * total;

        while (next < logits.length - 1 && (u -= logits[next]) >= 0) next += 1;
      } else {
        for (let i = 1; i < logits.length; i += 1) {
          if (logits[i] > logits[next]) next = i;
        }
      }

      seq.push(next);
      generated.push(next);
      if (next === this.END) break;
    }

    const done = generated.at(-1) === this.END;
    const words: number[][] = [[]];

    for (const token of done ? generated.slice(0, -1) : generated) {
      if (token === this.WORD) words.push([]);
      else words.at(-1)?.push(token);
    }

    const nonEmpty = words.filter((w) => w.length > 0);

    return done ? nonEmpty : nonEmpty.slice(0, -1);
  }

  /** Decode a word's stroke tokens into smooth Chaikin-curved polylines. */
  decodeWord(tokens: readonly number[], text: string): PenWord {
    return decodeWordTokens(tokens, text, this.paths, this.deltas, this.grid);
  }

  /** Encode user-drawn strokes for style cloning against this model's tokenizer. */
  encodeSample(
    strokes: readonly PenStroke[],
    promptText: string
  ): PenStyleSample | null {
    return encodeSampleWords(strokes, promptText, this.grid, this.merges);
  }

  /**
   * Stream synthesized handwritten words one at a time. When `sample` is
   * provided, primes every chunk with the user's own BPE-encoded pen strokes
   * under the unconditional writer vector so the reply stays in their hand.
   *
   * @yields {PenWord} Decoded smooth polylines for each synthesized word.
   */
  async *writeWords(options: PenWriteOptions): AsyncGenerator<PenWord> {
    const {
      nAtATime = 2,
      sample = null,
      seed = 0,
      temperature = 0,
      text,
      topK = null,
      writer = 'sam',
    } = options;
    const rng = mulberry32(seed);
    const words = text.trim().split(/\s+/).filter(Boolean);

    if (words.length === 0) return;

    const byteLen = (value: string) => textEncoder.encode(value).length;
    const useCloned = Boolean(sample && sample.tokenWords.length > 0);
    const activeWriter = useCloned ? '' : writer;
    const stepSize = useCloned ? 1 : nAtATime;

    let priorWords: readonly string[] = useCloned && sample ? sample.words : [];
    let priorTokens: ReadonlyArray<readonly number[]> =
      useCloned && sample ? sample.tokenWords : [];

    for (let i = 0; i < words.length; i += stepSize) {
      const chunk = words.slice(i, i + stepSize);
      let contextWords = priorWords;
      let contextTokens = priorTokens;

      if (byteLen([...contextWords, ...chunk].join(' ')) > this.maxTextLength) {
        if (useCloned && sample) {
          contextWords = [sample.words[0]];
          contextTokens = [sample.tokenWords[0]];
        } else {
          contextWords = [];
          contextTokens = [];
        }
      }

      const tokenCount = contextTokens.reduce(
        (sum, entry) => sum + entry.length + 2,
        1
      );

      if (tokenCount > this.maxSeqLength - 64 && contextTokens.length > 1) {
        contextWords = contextWords.slice(-1);
        contextTokens = contextTokens.slice(-1);
      }

      let generated = this.generateTokens(
        [...contextWords, ...chunk].join(' '),
        activeWriter,
        contextTokens,
        temperature,
        topK,
        rng
      );

      for (const fallbackWord of chunk.slice(generated.length)) {
        const retry = this.generateTokens(
          fallbackWord,
          activeWriter,
          [],
          temperature,
          topK,
          rng
        );

        generated.push(retry[0] ?? []);
      }

      generated = generated.slice(0, chunk.length);

      for (const [idx, wordTokens] of generated.entries()) {
        yield this.decodeWord(wordTokens, chunk[idx]);
      }
      await yieldTurn();

      if (useCloned && sample) {
        const lastOk = generated.at(-1);
        const lastChunkWord = chunk.at(-1);

        if (
          lastOk &&
          lastOk.length > 0 &&
          sample.words.length === 1 &&
          lastChunkWord !== undefined
        ) {
          priorWords = [sample.words[0], lastChunkWord];
          priorTokens = [sample.tokenWords[0], lastOk];
        } else {
          priorWords = sample.words;
          priorTokens = sample.tokenWords;
        }
      } else if (generated.every((entry) => entry.length > 0)) {
        priorWords = chunk.slice(-1);
        priorTokens = generated.slice(-1);
      } else {
        priorWords = [];
        priorTokens = [];
      }
    }
  }
}
