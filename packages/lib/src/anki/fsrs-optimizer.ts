/**
 * FSRS-6 Parameter Optimizer & Evaluator
 * Genuine Adam gradient descent (analytical BPTT) on binary cross-entropy log-loss
 * with FSRS-6 parameter bounds, L2 regularization toward defaults, cosine LR schedule,
 * and early stopping.
 */

import {
  FSRS6_DEFAULT_PARAMETERS,
  FSRS_S_MIN,
  computeFsrsFactor,
  forgettingCurve,
  getFsrsDecay,
  resolveFsrsWeights,
} from "./fsrs";

export interface FsrsOptimizerReview {
  rating: 1 | 2 | 3 | 4;
  deltaT: number;
}

export interface FsrsOptimizerItem {
  reviews: FsrsOptimizerReview[];
}

export interface FsrsEvaluationMetrics {
  logLoss: number;
  rmseBins: number;
}

export interface FsrsOptimizeOptions {
  maxIterations?: number;
  learningRate?: number;
  initialWeights?: readonly number[];
  enableShortTerm?: boolean;
}

export interface FsrsOptimizeResult {
  weights: number[];
  logLoss: number;
  rmseBins: number;
  defaultLogLoss: number;
  defaultRmseBins: number;
  reviewCount: number;
  cardCount: number;
}

/**
 * Standard FSRS-6 parameter clamping bounds [min, max] matching fsrs-rs.
 */
export const FSRS6_PARAMETER_BOUNDS: ReadonlyArray<readonly [number, number]> = [
  [FSRS_S_MIN, 100.0], // w[0] S0(Again)
  [FSRS_S_MIN, 100.0], // w[1] S0(Hard)
  [FSRS_S_MIN, 100.0], // w[2] S0(Good)
  [FSRS_S_MIN, 100.0], // w[3] S0(Easy)
  [1.0, 10.0],         // w[4] D0 base
  [0.001, 4.0],        // w[5] D0 exp
  [0.001, 4.0],        // w[6] D delta
  [0.001, 0.75],       // w[7] D mean reversion
  [0.0, 4.5],          // w[8] recall exp
  [0.0, 0.8],          // w[9] recall S power
  [0.001, 3.5],        // w[10] recall R exp
  [0.001, 5.0],        // w[11] forget base
  [0.001, 0.25],       // w[12] forget D power
  [0.001, 0.9],        // w[13] forget S power
  [0.0, 4.0],          // w[14] forget R exp
  [0.0, 1.0],          // w[15] hard penalty
  [1.0, 6.0],          // w[16] easy bonus
  [0.0, 2.0],          // w[17] short-term exp
  [0.0, 2.0],          // w[18] short-term offset
  [0.0, 0.8],          // w[19] short-term S power
  [0.1, 0.8],          // w[20] power-law decay
] as const;

const NUM_PARAMS = 21;
const PROB_EPS = 1e-7;
const NUM_RMSE_BINS = 20;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampWeights(weights: number[]): number[] {
  const out = new Array<number>(NUM_PARAMS);
  for (let i = 0; i < NUM_PARAMS; i++) {
    const [lo, hi] = FSRS6_PARAMETER_BOUNDS[i]!;
    const v = weights[i];
    out[i] =
      typeof v === "number" && Number.isFinite(v)
        ? clamp(v, lo, hi)
        : FSRS6_DEFAULT_PARAMETERS[i]!;
  }
  return out;
}

function computeRmseBins(
  binCounts: Float64Array,
  binPredSum: Float64Array,
  binLabelSum: Float64Array,
  totalN: number,
): number {
  if (totalN <= 0) return 0;
  let weightedSqErr = 0;
  for (let b = 0; b < NUM_RMSE_BINS; b++) {
    const n = binCounts[b]!;
    if (n > 0) {
      const meanPred = binPredSum[b]! / n;
      const meanLabel = binLabelSum[b]! / n;
      const diff = meanPred - meanLabel;
      weightedSqErr += n * diff * diff;
    }
  }
  return Math.sqrt(weightedSqErr / totalN);
}

/**
 * Evaluates FSRS-6 parameters on review history items, returning mean BCE log-loss
 * and binned calibration RMSE(bins).
 */
export function evaluateFsrsParameters(
  items: readonly FsrsOptimizerItem[],
  weights?: readonly number[],
): FsrsEvaluationMetrics {
  const w = resolveFsrsWeights(weights);
  const decay = getFsrsDecay(weights);
  const factor = computeFsrsFactor(decay);
  const d0Easy = clamp(w[4]! - Math.exp(3 * w[5]!) + 1, 1, 10);

  const binCounts = new Float64Array(NUM_RMSE_BINS);
  const binPredSum = new Float64Array(NUM_RMSE_BINS);
  const binLabelSum = new Float64Array(NUM_RMSE_BINS);

  let totalLoss = 0;
  let evaluableCount = 0;

  for (let c = 0; c < items.length; c++) {
    const reviews = items[c]!.reviews;
    if (reviews.length === 0) continue;

    const first = reviews[0]!;
    let s = Math.max(FSRS_S_MIN, w[first.rating - 1]!);
    let d = clamp(w[4]! - Math.exp(w[5]! * (first.rating - 1)) + 1, 1, 10);

    for (let t = 1; t < reviews.length; t++) {
      const rev = reviews[t]!;
      const rating = rev.rating;
      const dt = Math.max(0, rev.deltaT);

      if (dt > 0) {
        const r = Math.pow(1 + (factor * dt) / s, -decay);
        const p = clamp(r, PROB_EPS, 1 - PROB_EPS);
        const y = rating === 1 ? 0 : 1;
        totalLoss += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
        evaluableCount++;

        const bin = Math.min(NUM_RMSE_BINS - 1, Math.floor(p * NUM_RMSE_BINS));
        binCounts[bin]! += 1;
        binPredSum[bin]! += p;
        binLabelSum[bin]! += y;

        // Next stability (inter-day)
        if (rating === 1) {
          const sFail =
            w[11]! *
            Math.pow(d, -w[12]!) *
            (Math.pow(s + 1, w[13]!) - 1) *
            Math.exp(w[14]! * (1 - r));
          const sMax = s / Math.exp(w[17]! * w[18]!);
          s = Math.max(FSRS_S_MIN, Math.min(sFail, sMax));
        } else {
          const hardPen = rating === 2 ? w[15]! : 1;
          const easyBon = rating === 4 ? w[16]! : 1;
          const sNew =
            s *
            (1 +
              Math.exp(w[8]!) *
                (11 - d) *
                Math.pow(s, -w[9]!) *
                (Math.exp(w[10]! * (1 - r)) - 1) *
                hardPen *
                easyBon);
          s = Math.max(FSRS_S_MIN, sNew);
        }
      } else {
        // Same-day short-term stability update
        let sInc =
          Math.exp(w[17]! * (rating - 3 + w[18]!)) * Math.pow(s, -w[19]!);
        if (rating >= 3) {
          sInc = Math.max(1.0, sInc);
        }
        s = Math.max(FSRS_S_MIN, s * sInc);
      }

      // Difficulty update
      const deltaD = -w[6]! * (rating - 3);
      const dNext = d + deltaD * ((10 - d) / 9);
      d = clamp(w[7]! * d0Easy + (1 - w[7]!) * dNext, 1, 10);
    }
  }

  if (evaluableCount === 0) {
    // Touch forgettingCurve to keep consistent semantics on empty input
    void forgettingCurve(0, 1, decay);
    return { logLoss: 0, rmseBins: 0 };
  }

  return {
    logLoss: totalLoss / evaluableCount,
    rmseBins: computeRmseBins(binCounts, binPredSum, binLabelSum, evaluableCount),
  };
}

/**
 * Computes mean BCE log-loss and analytical BPTT gradient for all 21 FSRS-6 parameters.
 */
function forwardAndBackward(
  items: readonly FsrsOptimizerItem[],
  w: readonly number[],
  gradOut: Float64Array,
): { logLoss: number; evaluableCount: number } {
  gradOut.fill(0);

  const decay = w[20]!;
  const pow09 = Math.pow(0.9, -1 / decay);
  const factor = pow09 - 1;
  // d(factor)/d(decay) = 0.9^(-1/decay) * ln(0.9) / decay^2
  const dFactorDDecay = (pow09 * Math.log(0.9)) / (decay * decay);

  const rawD0Easy = w[4]! - Math.exp(3 * w[5]!) + 1;
  const d0Easy = clamp(rawD0Easy, 1, 10);
  const d0EasyActive = rawD0Easy > 1 && rawD0Easy < 10;
  const exp3w5 = Math.exp(3 * w[5]!);
  const expW8 = Math.exp(w[8]!);
  const expW17W18 = Math.exp(w[17]! * w[18]!);

  let totalLoss = 0;
  let evaluableCount = 0;

  // Reusable per-card trajectory buffers
  let maxLen = 16;
  for (let c = 0; c < items.length; c++) {
    if (items[c]!.reviews.length > maxLen) {
      maxLen = items[c]!.reviews.length;
    }
  }
  const sBuf = new Float64Array(maxLen);
  const dBuf = new Float64Array(maxLen);
  const rBuf = new Float64Array(maxLen);
  const baseBuf = new Float64Array(maxLen);
  const dRawBuf = new Float64Array(maxLen);
  const sFailBuf = new Float64Array(maxLen);
  const sMaxBuf = new Float64Array(maxLen);
  const sIncRawBuf = new Float64Array(maxLen);

  for (let c = 0; c < items.length; c++) {
    const reviews = items[c]!.reviews;
    const len = reviews.length;
    if (len < 2) continue;

    // Forward pass
    const first = reviews[0]!;
    const rawD0 = w[4]! - Math.exp(w[5]! * (first.rating - 1)) + 1;
    sBuf[0] = Math.max(FSRS_S_MIN, w[first.rating - 1]!);
    dBuf[0] = clamp(rawD0, 1, 10);
    dRawBuf[0] = rawD0;

    for (let t = 1; t < len; t++) {
      const rev = reviews[t]!;
      const rating = rev.rating;
      const dt = Math.max(0, rev.deltaT);
      const sPrev = sBuf[t - 1]!;
      const dPrev = dBuf[t - 1]!;

      if (dt > 0) {
        const base = 1 + (factor * dt) / sPrev;
        const r = Math.pow(base, -decay);
        baseBuf[t] = base;
        rBuf[t] = r;

        const p = clamp(r, PROB_EPS, 1 - PROB_EPS);
        const y = rating === 1 ? 0 : 1;
        totalLoss += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
        evaluableCount++;

        if (rating === 1) {
          const sFail =
            w[11]! *
            Math.pow(dPrev, -w[12]!) *
            (Math.pow(sPrev + 1, w[13]!) - 1) *
            Math.exp(w[14]! * (1 - r));
          const sMax = sPrev / expW17W18;
          sFailBuf[t] = sFail;
          sMaxBuf[t] = sMax;
          sBuf[t] = Math.max(FSRS_S_MIN, Math.min(sFail, sMax));
        } else {
          const hardPen = rating === 2 ? w[15]! : 1;
          const easyBon = rating === 4 ? w[16]! : 1;
          const sNew =
            sPrev *
            (1 +
              expW8 *
                (11 - dPrev) *
                Math.pow(sPrev, -w[9]!) *
                (Math.exp(w[10]! * (1 - r)) - 1) *
                hardPen *
                easyBon);
          sBuf[t] = Math.max(FSRS_S_MIN, sNew);
        }
      } else {
        const rawInc =
          Math.exp(w[17]! * (rating - 3 + w[18]!)) * Math.pow(sPrev, -w[19]!);
        sIncRawBuf[t] = rawInc;
        const effInc = rating >= 3 ? Math.max(1.0, rawInc) : rawInc;
        sBuf[t] = Math.max(FSRS_S_MIN, sPrev * effInc);
      }

      const deltaD = -w[6]! * (rating - 3);
      const dNext = dPrev + deltaD * ((10 - dPrev) / 9);
      const dRaw = w[7]! * d0Easy + (1 - w[7]!) * dNext;
      dRawBuf[t] = dRaw;
      dBuf[t] = clamp(dRaw, 1, 10);
    }

    // Backward pass (BPTT)
    let gS = 0;
    let gD = 0;

    for (let t = len - 1; t >= 1; t--) {
      const rev = reviews[t]!;
      const rating = rev.rating;
      const dt = Math.max(0, rev.deltaT);
      const sPrev = sBuf[t - 1]!;
      const dPrev = dBuf[t - 1]!;
      const sCurr = sBuf[t]!;

      let nextGS = 0;
      let nextGD = 0;

      // 1. Difficulty transition adjoint
      const dRaw = dRawBuf[t]!;
      if (gD !== 0 && dRaw > 1 && dRaw < 10) {
        const deltaD = -w[6]! * (rating - 3);
        const dNext = dPrev + deltaD * ((10 - dPrev) / 9);
        gradOut[7]! += gD * (d0Easy - dNext);

        if (d0EasyActive) {
          const gD0Easy = gD * w[7]!;
          gradOut[4]! += gD0Easy;
          gradOut[5]! += gD0Easy * (-3 * exp3w5);
        }

        const gDNext = gD * (1 - w[7]!);
        gradOut[6]! += gDNext * (-(rating - 3) * ((10 - dPrev) / 9));
        nextGD += gDNext * (1 + (w[6]! * (rating - 3)) / 9);
      }

      // 2. Stability transition adjoint + direct loss adjoint
      let gR = 0;

      if (dt > 0) {
        const r = rBuf[t]!;
        const y = rating === 1 ? 0 : 1;
        // Direct BCE loss gradient w.r.t. R: d/dR [-(y ln R + (1-y) ln(1-R))] = (R - y) / (R(1-R))
        if (r > PROB_EPS && r < 1 - PROB_EPS) {
          gR += (r - y) / (r * (1 - r));
        }

        if (gS !== 0 && sCurr > FSRS_S_MIN) {
          if (rating === 1) {
            const sFail = sFailBuf[t]!;
            const sMax = sMaxBuf[t]!;
            if (sFail <= sMax) {
              const powD = Math.pow(dPrev, -w[12]!);
              const exp14 = Math.exp(w[14]! * (1 - r));
              const sp1Pow = Math.pow(sPrev + 1, w[13]!);
              const other = w[11]! * powD * exp14;

              gradOut[11]! += gS * (powD * (sp1Pow - 1) * exp14);
              gradOut[12]! += gS * sFail * -Math.log(dPrev);
              nextGD += gS * sFail * (-w[12]! / dPrev);
              gradOut[13]! += gS * other * sp1Pow * Math.log(sPrev + 1);
              nextGS += gS * other * w[13]! * Math.pow(sPrev + 1, w[13]! - 1);
              gradOut[14]! += gS * sFail * (1 - r);
              gR += gS * sFail * -w[14]!;
            } else {
              nextGS += gS / expW17W18;
              gradOut[17]! += gS * (-sMax * w[18]!);
              gradOut[18]! += gS * (-sMax * w[17]!);
            }
          } else {
            const hardPen = rating === 2 ? w[15]! : 1;
            const easyBon = rating === 4 ? w[16]! : 1;
            const powS = Math.pow(sPrev, -w[9]!);
            const exp10 = Math.exp(w[10]! * (1 - r));
            const baseNoPen = expW8 * (11 - dPrev) * powS * (exp10 - 1);
            const A = baseNoPen * hardPen * easyBon;
            const gA = gS * sPrev;

            nextGS += gS * (1 + A * (1 - w[9]!));
            nextGD += gA * (-A / (11 - dPrev));
            gradOut[8]! += gA * A;
            gradOut[9]! += gA * A * -Math.log(sPrev);
            gradOut[10]! +=
              gA * expW8 * (11 - dPrev) * powS * hardPen * easyBon * exp10 * (1 - r);
            if (rating === 2) {
              gradOut[15]! += gA * baseNoPen;
            } else if (rating === 4) {
              gradOut[16]! += gA * baseNoPen;
            }
            gR +=
              gA * expW8 * (11 - dPrev) * powS * hardPen * easyBon * (-w[10]! * exp10);
          }
        }

        // Propagate gR into sPrev and w[20] (decay)
        if (gR !== 0) {
          const r = rBuf[t]!;
          const base = baseBuf[t]!;
          const dRds = (r * decay * factor * dt) / (sPrev * sPrev * base);
          const dRdDecay =
            r * (-Math.log(base) - (decay * (dt / sPrev) * dFactorDDecay) / base);
          nextGS += gR * dRds;
          gradOut[20]! += gR * dRdDecay;
        }
      } else {
        // Short-term (dt === 0) stability adjoint
        if (gS !== 0 && sCurr > FSRS_S_MIN) {
          const rawInc = sIncRawBuf[t]!;
          if (rating >= 3 && rawInc < 1.0) {
            nextGS += gS;
          } else {
            nextGS += gS * rawInc * (1 - w[19]!);
            gradOut[17]! += gS * sCurr * (rating - 3 + w[18]!);
            gradOut[18]! += gS * sCurr * w[17]!;
            gradOut[19]! += gS * sCurr * -Math.log(sPrev);
          }
        }
      }

      gS = nextGS;
      gD = nextGD;
    }

    // t = 0 initial state adjoint
    if (gS !== 0 && w[first.rating - 1]! > FSRS_S_MIN) {
      gradOut[first.rating - 1]! += gS;
    }
    const rawD0Final = dRawBuf[0]!;
    if (gD !== 0 && rawD0Final > 1 && rawD0Final < 10) {
      gradOut[4]! += gD;
      gradOut[5]! +=
        gD * (-(first.rating - 1) * Math.exp(w[5]! * (first.rating - 1)));
    }
  }

  if (evaluableCount > 0) {
    const invN = 1 / evaluableCount;
    for (let i = 0; i < NUM_PARAMS; i++) {
      gradOut[i]! *= invN;
    }
    return { logLoss: totalLoss * invN, evaluableCount };
  }

  return { logLoss: 0, evaluableCount: 0 };
}

/**
 * Optimizes 21 FSRS-6 parameters using Adam gradient descent with cosine LR decay,
 * parameter bounds clamping, L2 regularization toward default parameters, and early stopping.
 */
export function optimizeFsrsParameters(
  items: readonly FsrsOptimizerItem[],
  options?: FsrsOptimizeOptions,
): FsrsOptimizeResult {
  const cardCount = items.length;
  const defaultMetrics = evaluateFsrsParameters(items, FSRS6_DEFAULT_PARAMETERS);

  // Count evaluable reviews
  let evaluableReviews = 0;
  for (let c = 0; c < items.length; c++) {
    const reviews = items[c]!.reviews;
    for (let t = 1; t < reviews.length; t++) {
      if (reviews[t]!.deltaT > 0) {
        evaluableReviews++;
      }
    }
  }

  if (evaluableReviews === 0) {
    return {
      weights: [...FSRS6_DEFAULT_PARAMETERS],
      logLoss: defaultMetrics.logLoss,
      rmseBins: defaultMetrics.rmseBins,
      defaultLogLoss: defaultMetrics.logLoss,
      defaultRmseBins: defaultMetrics.rmseBins,
      reviewCount: 0,
      cardCount,
    };
  }

  const maxIterations = Math.max(1, Math.round(options?.maxIterations ?? 120));
  const baseLr = options?.learningRate ?? 0.04;
  const enableShortTerm = options?.enableShortTerm ?? true;

  let current = clampWeights(
    options?.initialWeights && options.initialWeights.length > 0
      ? [...resolveFsrsWeights(options.initialWeights)]
      : [...FSRS6_DEFAULT_PARAMETERS],
  );

  // Track best unregularized BCE log-loss; initialize with default weights to guarantee
  // optimized logLoss <= defaultLogLoss.
  let bestWeights = [...FSRS6_DEFAULT_PARAMETERS];
  let bestLogLoss = defaultMetrics.logLoss;

  // Check if custom initialWeights already beat default
  if (options?.initialWeights && options.initialWeights.length > 0) {
    const initEval = evaluateFsrsParameters(items, current);
    if (initEval.logLoss < bestLogLoss) {
      bestLogLoss = initEval.logLoss;
      bestWeights = [...current];
    }
  }

  const grad = new Float64Array(NUM_PARAMS);
  const m = new Float64Array(NUM_PARAMS);
  const v = new Float64Array(NUM_PARAMS);

  const beta1 = 0.9;
  const beta2 = 0.999;
  const adamEps = 1e-8;
  // Gentle L2 regularization scaled inversely with sample size to prevent overfitting
  const l2Lambda = 0.005 / Math.max(1, evaluableReviews);
  const patience = 20;
  let staleSteps = 0;

  for (let iter = 1; iter <= maxIterations; iter++) {
    const { logLoss } = forwardAndBackward(items, current, grad);

    if (Number.isFinite(logLoss) && logLoss < bestLogLoss - 1e-7) {
      bestLogLoss = logLoss;
      bestWeights = [...current];
      staleSteps = 0;
    } else {
      staleSteps++;
      if (staleSteps >= patience && iter >= 25) {
        break;
      }
    }

    // Cosine annealing learning rate
    const progress = (iter - 1) / maxIterations;
    const lr = baseLr * (0.05 + 0.95 * 0.5 * (1 + Math.cos(Math.PI * progress)));

    const biasCorrection1 = 1 - Math.pow(beta1, iter);
    const biasCorrection2 = 1 - Math.pow(beta2, iter);

    for (let i = 0; i < NUM_PARAMS; i++) {
      if (!enableShortTerm && (i === 17 || i === 18 || i === 19)) {
        continue;
      }

      const rawG = grad[i]!;
      if (!Number.isFinite(rawG)) continue;

      // Add L2 regularization gradient toward FSRS-6 defaults
      const regG = 2 * l2Lambda * (current[i]! - FSRS6_DEFAULT_PARAMETERS[i]!);
      // Clip gradient norm elementwise for numerical stability
      const g = clamp(rawG + regG, -10, 10);

      m[i] = beta1 * m[i]! + (1 - beta1) * g;
      v[i] = beta2 * v[i]! + (1 - beta2) * g * g;

      const mHat = m[i]! / biasCorrection1;
      const vHat = v[i]! / biasCorrection2;

      const [lo, hi] = FSRS6_PARAMETER_BOUNDS[i]!;
      current[i] = clamp(
        current[i]! - (lr * mHat) / (Math.sqrt(vHat) + adamEps),
        lo,
        hi,
      );
    }
  }

  // Final evaluation check on last iterate
  const finalIterMetrics = evaluateFsrsParameters(items, current);
  if (Number.isFinite(finalIterMetrics.logLoss) && finalIterMetrics.logLoss < bestLogLoss) {
    bestWeights = [...current];
    bestLogLoss = finalIterMetrics.logLoss;
  }

  const bestMetrics = evaluateFsrsParameters(items, bestWeights);

  return {
    weights: bestWeights,
    logLoss: bestMetrics.logLoss,
    rmseBins: bestMetrics.rmseBins,
    defaultLogLoss: defaultMetrics.logLoss,
    defaultRmseBins: defaultMetrics.rmseBins,
    reviewCount: evaluableReviews,
    cardCount,
  };
}
