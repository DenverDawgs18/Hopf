/**
 * Orientation sources, in order of preference:
 *   1. AbsoluteOrientationSensor (Generic Sensor API, Chrome/Android) with
 *      referenceFrame 'screen' — quaternion straight from the OS fusion.
 *   2. RelativeOrientationSensor (gyro+accel only; no compass jumps) if forced
 *      via ?sensor=relative or the absolute sensor fails.
 *   3. `deviceorientation` events (iOS Safari, everything else) → ZXY → quaternion,
 *      with screen-orientation compensation.
 * Each yields a device→Earth unit quaternion in screen coordinates.
 */
import { compensateScreen, fromDeviceOrientation, normalize, type Quat } from '../../shared/quat';

export type SensorKind = 'absolute' | 'relative' | 'deviceorientation';

export interface SensorHandle {
  kind: SensorKind;
  stop(): void;
}

type Listener = (q: Quat) => void;

/** Minimal typings for the Generic Sensor API (not in lib.dom). */
interface OrientationSensorLike extends EventTarget {
  quaternion?: [number, number, number, number] | null;
  start(): void;
  stop(): void;
  onreading: (() => void) | null;
  onerror: ((e: Event & { error?: Error }) => void) | null;
}
type OrientationSensorCtor = new (opts: { frequency?: number; referenceFrame?: 'device' | 'screen' }) => OrientationSensorLike;

type DOEWithPermission = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };

/**
 * iOS 13+ requires DeviceOrientationEvent.requestPermission() from a user
 * gesture. Call this synchronously at the top of a click handler (before any
 * await) and await the returned promise afterwards. No-op elsewhere.
 */
export function requestMotionPermission(): Promise<'granted' | 'denied' | 'not-required'> {
  const DOE = (window as unknown as { DeviceOrientationEvent?: DOEWithPermission }).DeviceOrientationEvent;
  if (DOE && typeof DOE.requestPermission === 'function') {
    return DOE.requestPermission().catch(() => 'denied' as const);
  }
  return Promise.resolve('not-required');
}

export function screenAngle(): number {
  const so = screen.orientation as ScreenOrientation | undefined;
  if (so && typeof so.angle === 'number') return so.angle;
  const legacy = (window as unknown as { orientation?: number }).orientation;
  return typeof legacy === 'number' ? legacy : 0;
}

function waitFirst(setup: (resolve: () => void) => void, ms: number): Promise<boolean> {
  return new Promise((res) => {
    const timer = setTimeout(() => res(false), ms);
    setup(() => {
      clearTimeout(timer);
      res(true);
    });
  });
}

async function tryGenericSensor(kind: 'absolute' | 'relative', onQ: Listener): Promise<SensorHandle | null> {
  const name = kind === 'absolute' ? 'AbsoluteOrientationSensor' : 'RelativeOrientationSensor';
  const Ctor = (window as unknown as Record<string, OrientationSensorCtor | undefined>)[name];
  if (!Ctor) return null;
  try {
    const perms = kind === 'absolute' ? ['accelerometer', 'gyroscope', 'magnetometer'] : ['accelerometer', 'gyroscope'];
    if (navigator.permissions?.query) {
      const states = await Promise.all(
        perms.map((p) => navigator.permissions.query({ name: p as PermissionName }).then((s) => s.state).catch(() => 'granted')),
      );
      if (states.some((s) => s === 'denied')) return null;
    }
    const sensor = new Ctor({ frequency: 60, referenceFrame: 'screen' });
    const q: Quat = { w: 1, x: 0, y: 0, z: 0 };
    let failed = false;
    const ok = await waitFirst((first) => {
      sensor.onreading = () => {
        const v = sensor.quaternion;
        if (!v) return;
        q.x = v[0];
        q.y = v[1];
        q.z = v[2];
        q.w = v[3];
        onQ(normalize(q));
        first();
      };
      sensor.onerror = () => {
        failed = true;
      };
      sensor.start();
    }, 1200);
    if (!ok || failed) {
      sensor.stop();
      return null;
    }
    return { kind, stop: () => sensor.stop() };
  } catch {
    return null;
  }
}

async function tryDeviceOrientation(onQ: Listener): Promise<SensorHandle | null> {
  if (!('DeviceOrientationEvent' in window)) return null;
  let handler: (e: DeviceOrientationEvent) => void = () => {};
  const out: Quat = { w: 1, x: 0, y: 0, z: 0 };
  const ok = await waitFirst((first) => {
    handler = (e) => {
      if (e.beta == null || e.gamma == null) return;
      const q = fromDeviceOrientation(e.alpha ?? 0, e.beta, e.gamma);
      onQ(compensateScreen(q, screenAngle(), out));
      first();
    };
    window.addEventListener('deviceorientation', handler);
  }, 1500);
  if (!ok) {
    window.removeEventListener('deviceorientation', handler);
    return null;
  }
  return { kind: 'deviceorientation', stop: () => window.removeEventListener('deviceorientation', handler) };
}

/**
 * Start the best available source. `force` (from ?sensor=) can pick one.
 * Resolves null when no source produces data (desktop browsers).
 */
export async function startOrientation(onQ: Listener, force?: string | null): Promise<SensorHandle | null> {
  const order: SensorKind[] =
    force === 'relative' ? ['relative', 'deviceorientation']
    : force === 'deviceorientation' || force === 'event' ? ['deviceorientation']
    : force === 'absolute' ? ['absolute', 'deviceorientation']
    : ['absolute', 'relative', 'deviceorientation'];
  for (const k of order) {
    const h = k === 'deviceorientation' ? await tryDeviceOrientation(onQ) : await tryGenericSensor(k, onQ);
    if (h) return h;
  }
  return null;
}
