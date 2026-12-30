import type { CameraPose } from '../../domain/kernel/RendererPort';
import type { Camera } from './Camera';

/** How much a flight rises to cross a distance: the usual value for maps. */
const RHO = 1.42;
const SECONDS_PER_UNIT = 0.5;
const MIN_SECONDS = 0.6;
const MAX_SECONDS = 2.5;

export interface FlightPath {
  seconds: number;
  /** `t` from 0 to 1. */
  at(t: number): CameraPose;
}

/**
 * Between two poses, so that the eye can follow: it backs off on the way when the goal is far, and
 * closes in on arrival. J. van Wijk and W. Nuij, "Smooth and efficient zooming and panning" (2003).
 */
export function flightPath(from: CameraPose, to: CameraPose): FlightPath {
  const w0 = from.distance;
  const w1 = to.distance;
  const across = Math.hypot(...to.target.map((v, i) => v - from.target[i]));
  const turn = Math.atan2(Math.sin(to.azimuth - from.azimuth), Math.cos(to.azimuth - from.azimuth));
  const zoomOnly = across < 1e-3 * Math.min(w0, w1);

  // `rise` is the paper's r: the path is a piece of a hyperbolic curve that starts at `rise0`.
  const rise = (w: number, sign: number): number =>
    -Math.asinh((w1 * w1 - w0 * w0 + sign * RHO ** 4 * across * across) / (2 * w * RHO * RHO * across));
  const rise0 = zoomOnly ? 0 : rise(w0, 1);
  const length = zoomOnly ? Math.abs(Math.log(w1 / w0)) / RHO : (rise(w1, -1) - rise0) / RHO;

  return {
    seconds: Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, length * SECONDS_PER_UNIT)),
    at(t) {
      if (t >= 1) return to;
      const eased = t * t * (3 - 2 * t);
      const r = rise0 + RHO * length * eased;
      const distance = zoomOnly ? w0 * (w1 / w0) ** eased : (w0 * Math.cosh(rise0)) / Math.cosh(r);
      const moved = zoomOnly
        ? eased
        : (w0 * (Math.cosh(rise0) * Math.tanh(r) - Math.sinh(rise0))) / (RHO * RHO * across);
      const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
      return {
        target: [
          mix(from.target[0], to.target[0], moved),
          mix(from.target[1], to.target[1], moved),
          mix(from.target[2], to.target[2], moved)
        ],
        distance,
        azimuth: from.azimuth + turn * eased,
        elevation: mix(from.elevation, to.elevation, eased)
      };
    }
  };
}

/** Takes the camera to a place in plain sight instead of jumping there. Anything else that moves it wins. */
export class CameraFlight {
  private readonly camera: Camera;
  private readonly onMove: () => void;
  private frame = 0;

  constructor(camera: Camera, onMove: () => void) {
    this.camera = camera;
    this.onMove = onMove;
  }

  /** `place` puts the camera at its goal; the flight then goes there from where the camera was. */
  to(place: () => void): void {
    this.stop();
    const { projection: _, ...from } = this.camera.getPose();
    place();
    const { projection: __, ...goal } = this.camera.getPose();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.onMove();
      return;
    }
    const path = flightPath(from, goal);
    let start: number | null = null;
    const move = (t: number): string => {
      this.camera.setPose(path.at(t));
      this.onMove();
      return this.where();
    };
    let last = move(0);
    const tick = (now: number): void => {
      this.frame = 0;
      if (this.where() !== last) return;
      start ??= now;
      const t = Math.min(1, (now - start) / 1000 / path.seconds);
      last = move(t);
      if (t < 1) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private where(): string {
    const { target, distance, azimuth, elevation } = this.camera.getPose();
    return [...target, distance, azimuth, elevation, this.camera.getEyeLock()].join();
  }
}
