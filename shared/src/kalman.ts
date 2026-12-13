import type { DeviceSourceType, TelemetryIngestPayload } from './index.js';

export const WATCH_NATIVE_GPS_MAX_RATE_HZ = 1;
export const PHONE_NATIVE_GPS_MAX_RATE_HZ = 1;
export const KALMAN_INTERPOLATION_TARGET_HZ = 10;
export const IMU_FUSION_TARGET_HZ = 10;
export const BLE_GNSS_NATIVE_RATE_HZ = 10;

const METERS_PER_DEG_LAT = 111_320;
const MAX_CLAMPED_ACCEL_MPS2 = 18.0; // Clamp extreme sensor spikes (> ~1.8g linear sprint accel)

/**
 * 10 Hz Inertial Measurement Unit (IMU) linear acceleration sample in local ENU
 * (East-North-Up) frame, typically derived from linear accelerometer + rotation vector / compass.
 */
export interface ImuSample {
  timestampMs: number;
  /** Linear acceleration East (m/s^2), gravity removed. */
  accelEastMps2: number;
  /** Linear acceleration North (m/s^2), gravity removed. */
  accelNorthMps2: number;
  /** Optional vertical linear acceleration Up (m/s^2). */
  accelUpMps2?: number;
  /** Optional compass/fused yaw heading in degrees (0 = North, 90 = East). */
  headingDegrees?: number;
}

/**
 * Converts device/body-frame horizontal linear acceleration (right, forward)
 * into world ENU (East, North) acceleration using compass/yaw heading in degrees.
 */
export function bodyLinearAccelToEnu(
  accelRightMps2: number,
  accelForwardMps2: number,
  headingDegrees: number,
): { accelEastMps2: number; accelNorthMps2: number } {
  const rad = (headingDegrees * Math.PI) / 180;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  return {
    accelEastMps2: accelForwardMps2 * sinH + accelRightMps2 * cosH,
    accelNorthMps2: accelForwardMps2 * cosH - accelRightMps2 * sinH,
  };
}

export interface KalmanInterpolatorOptions {
  /** Target output sample rate in Hz (default 10 Hz). */
  targetRateHz?: number;
  /** Assumed acceleration process noise std-dev in m/s^2 when IMU is absent (default 2.5 m/s^2). */
  processNoiseAccelMps2?: number;
  /** Residual IMU acceleration noise std-dev in m/s^2 when 10 Hz IMU is fused (default 0.9 m/s^2). */
  imuAccelNoiseMps2?: number;
  /** Fallback measurement accuracy (meters) when a GPS fix omits accuracyMeters. */
  defaultAccuracyMeters?: number;
  /** Maximum gap between consecutive fixes to interpolate across (ms, default 5000 ms). */
  maxInterpolationGapMs?: number;
}

interface AxisState {
  p: number; // position (m)
  v: number; // velocity (m/s)
  p00: number;
  p01: number;
  p11: number;
}

function clampAccel(a: number): number {
  if (!Number.isFinite(a)) return 0;
  return Math.max(-MAX_CLAMPED_ACCEL_MPS2, Math.min(MAX_CLAMPED_ACCEL_MPS2, a));
}

function predictAxis(
  s: AxisState,
  dt: number,
  sigmaA2: number,
  controlAccel = 0,
): AxisState {
  const a = clampAccel(controlAccel);
  const dt2 = dt * dt;
  const dt3 = dt2 * dt;
  const dt4 = dt2 * dt2;
  const q00 = 0.25 * dt4 * sigmaA2;
  const q01 = 0.5 * dt3 * sigmaA2;
  const q11 = dt2 * sigmaA2;

  return {
    p: s.p + s.v * dt + 0.5 * a * dt2,
    v: s.v + a * dt,
    p00: s.p00 + 2 * dt * s.p01 + dt2 * s.p11 + q00,
    p01: s.p01 + dt * s.p11 + q01,
    p11: s.p11 + q11,
  };
}

function updateAxisPosition(
  pred: AxisState,
  measurementPos: number,
  measurementVar: number,
): AxisState {
  const innovation = measurementPos - pred.p;
  const s = Math.max(1e-9, pred.p00 + measurementVar);
  const k0 = pred.p00 / s;
  const k1 = pred.p01 / s;

  const p00 = Math.max(1e-6, (1 - k0) * pred.p00);
  const p01 = (1 - k0) * pred.p01;
  const p11 = Math.max(1e-6, pred.p11 - k1 * pred.p01);

  return {
    p: pred.p + k0 * innovation,
    v: pred.v + k1 * innovation,
    p00,
    p01,
    p11,
  };
}

/**
 * Evaluates the exact minimum-acceleration Kalman smoother bridge (integrated
 * Wiener process conditioned on the Kalman-filtered boundary states at t0 and t1)
 * at normalized time u in (0, 1). Guarantees C1 continuity in both position and
 * velocity with zero sawtooth jump at either emitted endpoint.
 */
function evaluateKalmanBridge(
  start: AxisState,
  end: AxisState,
  totalDtSec: number,
  u: number,
  sigmaA2: number,
): AxisState {
  const u2 = u * u;
  const u3 = u2 * u;

  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;

  const dh00 = 6 * u2 - 6 * u;
  const dh10 = 3 * u2 - 4 * u + 1;
  const dh01 = -6 * u2 + 6 * u;
  const dh11 = 3 * u2 - 2 * u;

  const p =
    h00 * start.p +
    h10 * totalDtSec * start.v +
    h01 * end.p +
    h11 * totalDtSec * end.v;

  const v =
    (dh00 * start.p +
      dh10 * totalDtSec * start.v +
      dh01 * end.p +
      dh11 * totalDtSec * end.v) /
    Math.max(1e-6, totalDtSec);

  const endpointVar = (1 - u) * start.p00 + u * end.p00;
  const dt4 = Math.pow(totalDtSec, 4);
  const bridgeProcessVar = (sigmaA2 * dt4 * u2 * (1 - u) * (1 - u)) / 12;

  return {
    p,
    v,
    p00: Math.max(1e-6, endpointVar + bridgeProcessVar),
    p01: (1 - u) * start.p01 + u * end.p01,
    p11: Math.max(1e-6, (1 - u) * start.p11 + u * end.p11),
  };
}

/**
 * Smoothly corrects an IMU-integrated intermediate state by blending the
 * GPS-update endpoint residual (deltaP, deltaV) with C1 Hermite boundary weights
 * that are 0 at u=0 (preserving continuity with the previously emitted point)
 * and 1 at u=1 (matching the GPS-updated Kalman state exactly).
 */
function applyResidualCorrection(
  imuPred: AxisState,
  deltaP: number,
  deltaV: number,
  totalDtSec: number,
  u: number,
  endP00: number,
  startP00: number,
): AxisState {
  const u2 = u * u;
  const u3 = u2 * u;
  // Smooth cubic residual correction with r(0)=0, r'(0)=0, r(1)=deltaP, r'(1)=deltaV
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  const dh01 = -6 * u2 + 6 * u;
  const dh11 = 3 * u2 - 2 * u;

  const corrP = h01 * deltaP + h11 * totalDtSec * deltaV;
  const corrV = (dh01 * deltaP + dh11 * totalDtSec * deltaV) / Math.max(1e-6, totalDtSec);

  return {
    p: imuPred.p + corrP,
    v: imuPred.v + corrV,
    p00: Math.max(1e-6, Math.min(imuPred.p00, (1 - u) * startP00 + u * endP00)),
    p01: imuPred.p01,
    p11: imuPred.p11,
  };
}

/**
 * Returns true when a tracking source should run through the 10 Hz Kalman filter
 * interpolator (Wear OS, Apple Watch, and Phone GPS).
 * External Bluetooth GNSS receivers are assumed capable of native 10 Hz GPS reading
 * and do not require synthetic interpolation.
 */
export function shouldUseKalmanInterpolation(
  sourceType: DeviceSourceType,
  targetRateHz: number,
): boolean {
  if (
    sourceType !== 'wear_os' &&
    sourceType !== 'apple_watch' &&
    sourceType !== 'phone'
  ) {
    return false;
  }
  return targetRateHz > WATCH_NATIVE_GPS_MAX_RATE_HZ;
}

/**
 * 2D + Altitude Kalman Filter with 10 Hz IMU Sensor Fusion & Smoother-Interpolator.
 *
 * Designed for 1 Hz GPS sources (Wear OS, Apple Watch, Phone GPS):
 * - Projects GPS fixes into a local ENU tangent plane (East/North meters).
 * - Accepts optional 10 Hz IMU linear acceleration samples (`addImuSample` or inline
 *   `imuSamples` passed to `processFix`) as the Kalman control input B*u so sprints,
 *   decelerations, and sharp cuts between 1 Hz GPS fixes follow true inertial dynamics.
 * - Updates with each 1 Hz GPS measurement (weighted by reported `accuracyMeters`) to
 *   eliminate IMU drift and smooth noisy GPS fixes.
 * - Emits 10 Hz (100 ms) estimated points between consecutive GPS fixes with C1
 *   continuity and zero teleportation jumps.
 */
export class GpsKalmanInterpolator {
  private targetRateHz: number;
  private readonly sigmaA2: number;
  private readonly imuSigmaA2: number;
  private readonly altSigmaA2: number;
  private readonly defaultAccuracyMeters: number;
  private readonly maxInterpolationGapMs: number;

  private originLat: number | null = null;
  private originLon: number | null = null;
  private cosOriginLat = 1;

  private stateX: AxisState | null = null;
  private stateY: AxisState | null = null;
  private stateAlt: AxisState | null = null;
  private lastTimestampMs: number | null = null;
  private lastFixTemplate: TelemetryIngestPayload | null = null;
  private imuBuffer: ImuSample[] = [];

  constructor(options: KalmanInterpolatorOptions = {}) {
    this.targetRateHz = Math.max(
      1,
      Math.min(10, Math.round(options.targetRateHz ?? KALMAN_INTERPOLATION_TARGET_HZ)),
    );
    const accel = options.processNoiseAccelMps2 ?? 2.5;
    const imuNoise = options.imuAccelNoiseMps2 ?? 0.9;
    this.sigmaA2 = accel * accel;
    this.imuSigmaA2 = imuNoise * imuNoise;
    this.altSigmaA2 = 0.5 * 0.5;
    this.defaultAccuracyMeters = options.defaultAccuracyMeters ?? 5;
    this.maxInterpolationGapMs = options.maxInterpolationGapMs ?? 5000;
  }

  setTargetRateHz(hz: number): void {
    this.targetRateHz = Math.max(1, Math.min(10, Math.round(hz)));
  }

  getTargetRateHz(): number {
    return this.targetRateHz;
  }

  /**
   * Buffers a 10 Hz IMU linear acceleration sample for fusion into the next
   * GPS interpolation interval and real-time `predictAt` calls.
   */
  addImuSample(sample: ImuSample): void {
    if (!Number.isFinite(sample.timestampMs)) return;
    this.imuBuffer.push({
      timestampMs: sample.timestampMs,
      accelEastMps2: clampAccel(sample.accelEastMps2),
      accelNorthMps2: clampAccel(sample.accelNorthMps2),
      accelUpMps2:
        sample.accelUpMps2 !== undefined ? clampAccel(sample.accelUpMps2) : undefined,
      headingDegrees: sample.headingDegrees,
    });
    if (this.imuBuffer.length > 200) {
      this.imuBuffer.splice(0, this.imuBuffer.length - 200);
    }
  }

  reset(): void {
    this.originLat = null;
    this.originLon = null;
    this.cosOriginLat = 1;
    this.stateX = null;
    this.stateY = null;
    this.stateAlt = null;
    this.lastTimestampMs = null;
    this.lastFixTemplate = null;
    this.imuBuffer = [];
  }

  private toLocalMeters(lat: number, lon: number): { x: number; y: number } {
    const oLat = this.originLat ?? lat;
    const oLon = this.originLon ?? lon;
    return {
      x: (lon - oLon) * METERS_PER_DEG_LAT * this.cosOriginLat,
      y: (lat - oLat) * METERS_PER_DEG_LAT,
    };
  }

  private toLatLon(x: number, y: number): { latitude: number; longitude: number } {
    const oLat = this.originLat ?? 0;
    const oLon = this.originLon ?? 0;
    return {
      latitude: oLat + y / METERS_PER_DEG_LAT,
      longitude: oLon + x / (METERS_PER_DEG_LAT * this.cosOriginLat),
    };
  }

  private averageImuInWindow(
    samples: ImuSample[],
    startMs: number,
    endMs: number,
  ): { ax: number; ay: number; az: number; count: number } {
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let count = 0;
    for (const s of samples) {
      if (s.timestampMs > startMs && s.timestampMs <= endMs) {
        sumX += s.accelEastMps2;
        sumY += s.accelNorthMps2;
        sumZ += s.accelUpMps2 ?? 0;
        count += 1;
      }
    }
    if (count === 0) {
      // Fall back to nearest sample within 150ms of window midpoint if slightly jittered
      const mid = (startMs + endMs) / 2;
      let best: ImuSample | null = null;
      let bestDist = 150;
      for (const s of samples) {
        const d = Math.abs(s.timestampMs - mid);
        if (d <= bestDist) {
          bestDist = d;
          best = s;
        }
      }
      if (best) {
        return {
          ax: best.accelEastMps2,
          ay: best.accelNorthMps2,
          az: best.accelUpMps2 ?? 0,
          count: 1,
        };
      }
      return { ax: 0, ay: 0, az: 0, count: 0 };
    }
    return {
      ax: sumX / count,
      ay: sumY / count,
      az: sumZ / count,
      count,
    };
  }

  private buildPayload(
    template: TelemetryIngestPayload,
    timestampMs: number,
    x: AxisState,
    y: AxisState,
    alt: AxisState | null,
    interpolated: boolean,
    imuFused: boolean,
    kalmanDerived = true,
  ): TelemetryIngestPayload {
    const { latitude, longitude } = this.toLatLon(x.p, y.p);
    const speed = Math.hypot(x.v, y.v);
    const heading =
      speed >= 0.15
        ? ((Math.atan2(x.v, y.v) * 180) / Math.PI + 360) % 360
        : template.headingDegrees;
    const estimatedAccuracy = Math.sqrt(Math.max(0.25, (x.p00 + y.p00) / 2));

    return {
      ...template,
      source: kalmanDerived ? 'kf' : (template.source ?? 'gps'),
      latitude,
      longitude,
      altitudeMeters: alt ? Math.round(alt.p * 100) / 100 : template.altitudeMeters,
      accuracyMeters: Math.round(estimatedAccuracy * 100) / 100,
      speedMetersPerSec: Math.round(speed * 100) / 100,
      headingDegrees:
        heading !== undefined ? Math.round(heading * 10) / 10 : undefined,
      recordedAt: new Date(timestampMs).toISOString(),
      metadata: {
        ...template.metadata,
        kalmanFiltered: kalmanDerived,
        kalmanInterpolated: interpolated,
        imuFused,
        kalmanTargetRateHz: this.targetRateHz,
        sensorRateHz: WATCH_NATIVE_GPS_MAX_RATE_HZ,
      },
    };
  }

  /**
   * Ingests a raw 1 Hz GPS fix (and any buffered/provided 10 Hz IMU samples) and
   * returns chronologically ordered 10 Hz Kalman-filtered + interpolated samples.
   */
  processFix(
    fix: TelemetryIngestPayload,
    extraImuSamples?: ReadonlyArray<ImuSample>,
  ): TelemetryIngestPayload[] {
    if (extraImuSamples && extraImuSamples.length > 0) {
      for (const s of extraImuSamples) {
        this.addImuSample(s);
      }
    }

    const fixMs = fix.recordedAt ? new Date(fix.recordedAt).getTime() : Date.now();
    const validMs = Number.isFinite(fixMs) ? fixMs : Date.now();

    const accuracy =
      typeof fix.accuracyMeters === 'number' &&
      Number.isFinite(fix.accuracyMeters) &&
      fix.accuracyMeters > 0
        ? Math.max(1.5, fix.accuracyMeters)
        : this.defaultAccuracyMeters;
    const measVar = accuracy * accuracy;

    // First fix or large gap (> maxInterpolationGapMs) -> initialize filter state directly
    if (
      this.stateX === null ||
      this.stateY === null ||
      this.lastTimestampMs === null ||
      validMs - this.lastTimestampMs > this.maxInterpolationGapMs
    ) {
      this.originLat = fix.latitude;
      this.originLon = fix.longitude;
      this.cosOriginLat = Math.max(0.15, Math.cos((fix.latitude * Math.PI) / 180));

      let initVx = 0;
      let initVy = 0;
      if (
        typeof fix.speedMetersPerSec === 'number' &&
        Number.isFinite(fix.speedMetersPerSec) &&
        fix.speedMetersPerSec >= 0 &&
        typeof fix.headingDegrees === 'number' &&
        Number.isFinite(fix.headingDegrees)
      ) {
        const rad = (fix.headingDegrees * Math.PI) / 180;
        initVx = fix.speedMetersPerSec * Math.sin(rad);
        initVy = fix.speedMetersPerSec * Math.cos(rad);
      }

      const initVelVar = 4.0;
      this.stateX = { p: 0, v: initVx, p00: measVar, p01: 0, p11: initVelVar };
      this.stateY = { p: 0, v: initVy, p00: measVar, p01: 0, p11: initVelVar };
      this.stateAlt =
        typeof fix.altitudeMeters === 'number' && Number.isFinite(fix.altitudeMeters)
          ? { p: fix.altitudeMeters, v: 0, p00: measVar * 2, p01: 0, p11: 1.0 }
          : null;
      this.lastTimestampMs = validMs;
      this.lastFixTemplate = fix;
      this.imuBuffer = this.imuBuffer.filter((s) => s.timestampMs > validMs);

      return [
        this.buildPayload(
          fix,
          validMs,
          this.stateX,
          this.stateY,
          this.stateAlt,
          false,
          false,
          false,
        ),
      ];
    }

    if (validMs <= this.lastTimestampMs) {
      return [];
    }

    const prevMs = this.lastTimestampMs;
    const totalGapMs = validMs - prevMs;
    const totalDtSec = totalGapMs / 1000;
    const prevX = this.stateX;
    const prevY = this.stateY;
    const prevAlt = this.stateAlt;

    // Extract IMU samples inside (prevMs, validMs]
    const intervalImu = this.imuBuffer.filter(
      (s) => s.timestampMs > prevMs - 100 && s.timestampMs <= validMs + 50,
    );
    this.imuBuffer = this.imuBuffer.filter((s) => s.timestampMs > validMs);
    const hasImu = intervalImu.some(
      (s) => s.timestampMs > prevMs && s.timestampMs <= validMs,
    );

    const stepMs = Math.round(1000 / this.targetRateHz);
    const stepTimestamps: number[] = [];
    if (this.targetRateHz > 1 && totalGapMs > stepMs) {
      for (let t = prevMs + stepMs; t < validMs - 1; t += stepMs) {
        stepTimestamps.push(t);
      }
    }
    stepTimestamps.push(validMs);

    const z = this.toLocalMeters(fix.latitude, fix.longitude);

    if (hasImu) {
      // IMU-FUSED PATH: step forward at 10 Hz using 10 Hz IMU linear acceleration control input
      const predStepsX: AxisState[] = [];
      const predStepsY: AxisState[] = [];
      const predStepsAlt: Array<AxisState | null> = [];

      let curT = prevMs;
      let curX = prevX;
      let curY = prevY;
      let curAlt = prevAlt;

      for (const t of stepTimestamps) {
        const dtSec = Math.max(0.001, (t - curT) / 1000);
        const imu = this.averageImuInWindow(intervalImu, curT, t);
        const noiseVar = imu.count > 0 ? this.imuSigmaA2 : this.sigmaA2;
        curX = predictAxis(curX, dtSec, noiseVar, imu.ax);
        curY = predictAxis(curY, dtSec, noiseVar, imu.ay);
        curAlt = curAlt
          ? predictAxis(curAlt, dtSec, this.altSigmaA2, imu.az)
          : null;
        predStepsX.push(curX);
        predStepsY.push(curY);
        predStepsAlt.push(curAlt);
        curT = t;
      }

      const endPredX = predStepsX[predStepsX.length - 1];
      const endPredY = predStepsY[predStepsY.length - 1];
      const endPredAlt = predStepsAlt[predStepsAlt.length - 1];

      // Kalman GPS measurement update at validMs removes IMU drift
      const nextX = updateAxisPosition(endPredX, z.x, measVar);
      const nextY = updateAxisPosition(endPredY, z.y, measVar);
      let nextAlt = endPredAlt;
      if (
        typeof fix.altitudeMeters === 'number' &&
        Number.isFinite(fix.altitudeMeters)
      ) {
        nextAlt = nextAlt
          ? updateAxisPosition(nextAlt, fix.altitudeMeters, measVar * 2)
          : { p: fix.altitudeMeters, v: 0, p00: measVar * 2, p01: 0, p11: 1.0 };
      }

      const deltaPx = nextX.p - endPredX.p;
      const deltaVx = nextX.v - endPredX.v;
      const deltaPy = nextY.p - endPredY.p;
      const deltaVy = nextY.v - endPredY.v;

      const output: TelemetryIngestPayload[] = [];
      for (let i = 0; i < stepTimestamps.length - 1; i += 1) {
        const t = stepTimestamps[i];
        const u = (t - prevMs) / totalGapMs;
        const corrX = applyResidualCorrection(
          predStepsX[i],
          deltaPx,
          deltaVx,
          totalDtSec,
          u,
          nextX.p00,
          prevX.p00,
        );
        const corrY = applyResidualCorrection(
          predStepsY[i],
          deltaPy,
          deltaVy,
          totalDtSec,
          u,
          nextY.p00,
          prevY.p00,
        );
        const corrAlt =
          predStepsAlt[i] && endPredAlt && nextAlt
            ? applyResidualCorrection(
                predStepsAlt[i]!,
                nextAlt.p - endPredAlt.p,
                nextAlt.v - endPredAlt.v,
                totalDtSec,
                u,
                nextAlt.p00,
                prevAlt?.p00 ?? nextAlt.p00,
              )
            : nextAlt;
        output.push(this.buildPayload(fix, t, corrX, corrY, corrAlt, true, true));
      }

      // Actual 1 Hz GPS measurement anchor at validMs -> tagged 'gps' (not interpolated)
      output.push(this.buildPayload(fix, validMs, nextX, nextY, nextAlt, false, true, false));

      this.stateX = nextX;
      this.stateY = nextY;
      this.stateAlt = nextAlt;
      this.lastTimestampMs = validMs;
      this.lastFixTemplate = fix;
      return output;
    }

    // GPS-ONLY FALLBACK PATH: exact constant-velocity Kalman filter + minimum-acceleration bridge
    const predX = predictAxis(prevX, totalDtSec, this.sigmaA2);
    const predY = predictAxis(prevY, totalDtSec, this.sigmaA2);
    const nextX = updateAxisPosition(predX, z.x, measVar);
    const nextY = updateAxisPosition(predY, z.y, measVar);

    let nextAlt: AxisState | null = prevAlt
      ? predictAxis(prevAlt, totalDtSec, this.altSigmaA2)
      : null;
    if (
      typeof fix.altitudeMeters === 'number' &&
      Number.isFinite(fix.altitudeMeters)
    ) {
      nextAlt = nextAlt
        ? updateAxisPosition(nextAlt, fix.altitudeMeters, measVar * 2)
        : { p: fix.altitudeMeters, v: 0, p00: measVar * 2, p01: 0, p11: 1.0 };
    }

    const output: TelemetryIngestPayload[] = [];
    for (let i = 0; i < stepTimestamps.length - 1; i += 1) {
      const t = stepTimestamps[i];
      const u = (t - prevMs) / totalGapMs;
      const midX = evaluateKalmanBridge(prevX, nextX, totalDtSec, u, this.sigmaA2);
      const midY = evaluateKalmanBridge(prevY, nextY, totalDtSec, u, this.sigmaA2);
      const midAlt =
        prevAlt && nextAlt
          ? evaluateKalmanBridge(prevAlt, nextAlt, totalDtSec, u, this.altSigmaA2)
          : nextAlt;
      output.push(this.buildPayload(fix, t, midX, midY, midAlt, true, false));
    }

    // Actual 1 Hz GPS measurement anchor at validMs -> tagged 'gps' (not interpolated)
    output.push(this.buildPayload(fix, validMs, nextX, nextY, nextAlt, false, false, false));

    this.stateX = nextX;
    this.stateY = nextY;
    this.stateAlt = nextAlt;
    this.lastTimestampMs = validMs;
    this.lastFixTemplate = fix;

    return output;
  }

  /**
   * Forward-predicts the current Kalman state (fusing any buffered IMU readings
   * since the last GPS fix) at timestampMs without mutating the filter state.
   */
  predictAt(timestampMs: number): TelemetryIngestPayload | null {
    if (
      !this.stateX ||
      !this.stateY ||
      this.lastTimestampMs === null ||
      !this.lastFixTemplate
    ) {
      return null;
    }
    const dtMs = timestampMs - this.lastTimestampMs;
    if (dtMs <= 0 || dtMs > this.maxInterpolationGapMs) {
      return null;
    }
    const dtSec = dtMs / 1000;
    const imu = this.averageImuInWindow(this.imuBuffer, this.lastTimestampMs, timestampMs);
    const hasImu = imu.count > 0;
    const noiseVar = hasImu ? this.imuSigmaA2 : this.sigmaA2;
    const predX = predictAxis(this.stateX, dtSec, noiseVar, imu.ax);
    const predY = predictAxis(this.stateY, dtSec, noiseVar, imu.ay);
    const predAlt = this.stateAlt
      ? predictAxis(this.stateAlt, dtSec, this.altSigmaA2, imu.az)
      : null;
    return this.buildPayload(
      this.lastFixTemplate,
      timestampMs,
      predX,
      predY,
      predAlt,
      true,
      hasImu,
    );
  }
}
