# Hopf Window

Your phone becomes a live controller for a 3D visualization of the **Hopf fibration** on your laptop.
The phone's orientation is a unit quaternion — a point on the 3‑sphere S³ — and the display draws the
Hopf fiber through that point, surrounded by nested tori of linked circles. Tilt the phone; the
fibration moves with it.

```
phone (sensors → quaternion) ──wss──▶ Node relay (rooms) ──wss──▶ laptop (smoothing → Three.js)
```

## Quick start

```bash
npm install
npm run dev          # http://localhost:5173
```

### Test it in 30 seconds (no phone needed)

Pick any of these while `npm run dev` is running:

| How | What it exercises |
|---|---|
| `npm run sim` in a second terminal | A fake phone that joins the newest room and streams a wandering orientation at 60 Hz through the real relay (binary protocol, clock sync, params). |
| **Click the QR code** on the display | Opens the real controller page in a new tab in *drag mode*: drag the pad to rotate, try Recenter, the radius slider, and Drive/Orbit. |
| **Drag on the display** | Local manual control (no networking). |
| `npm run check` | Typecheck + unit tests + production build. |

Press **D** on the display for the debug overlay (raw/smoothed quaternion, msg/s, latency).

### Demo with your phone

Phones only expose motion sensors to **HTTPS** pages, so use the tunnel:

```bash
npm run tunnel
```

This builds the app, starts the server, and opens a free Cloudflare *quick tunnel* (no account;
the `cloudflared` binary is fetched automatically by the `cloudflared` npm package, or your
system install is used if it is on `PATH`). It prints something like:

```
Public URL:  https://some-random-words.trycloudflare.com
```

1. Open that URL **on the laptop** — this is the display.
2. **Scan the QR code** in the bottom-right corner with your phone.
3. Tap **Start** (iOS will ask for motion access → *Allow*).
4. Hold the phone upright with the screen facing you and tap **Recenter**. That pose is now
   "neutral": the hero fiber is the unit circle and its base point sits at the north pole.

The QR code always uses the public tunnel URL when one exists (the server exposes it at
`/api/config`), so it works even if you opened the display at `http://localhost:5173`.
You can also set it yourself: `PUBLIC_URL=https://… npm start`.

## Deploy to Fly.io

A permanent HTTPS URL, so no tunnel is needed: open `https://hopf-window-4b48fa.fly.dev` on the laptop and scan the QR.
The repo has a `Dockerfile` and `fly.toml` (app `hopf-window-4b48fa`, region `iad`).

```bash
fly deploy --ha=false
```

`--ha=false` matters: rooms live in the server's memory, so the app must run exactly **one** machine
(the phone and the display have to land on the same one). `fly.toml` keeps that machine always on
(`auto_stop_machines = "off"`) so WebSockets are never cut mid-demo. To move it closer to you,
change `primary_region` (e.g. `lhr`, `fra`, `sjc`, `nrt`) and redeploy; latency to the region is
most of the phone→display latency.

## Controls

**Phone**
- **Recenter** — store the current orientation `q_ref`; from then on the phone sends `q_ref⁻¹ ⊗ q`.
- **Drive / Orbit camera** — *Drive* (default): the orientation picks the fiber. *Orbit*: the
  orientation spins the camera around a frozen fibration.
- **Base-circle radius** — angular radius (on S²) of the inner ring of base points; the two outer
  rings scale with it.

**Display keys**
- `D` debug overlay · `[` / `]` smoothing τ −/+ 10 ms · `M` toggle mode · `F` fullscreen · drag to rotate.

**URL options**
- Display: `?debug` (overlay on), `?tau=0.06` (smoothing seconds), `?room=ABCD` (fixed room code), `?world=hopf`.
- Phone: `&sensor=absolute|relative|deviceorientation|drag` to force a source, `&sim` for drag mode.

## How it works

### Orientation pipeline (phone)

1. **Source.** `AbsoluteOrientationSensor({ frequency: 60, referenceFrame: 'screen' })` when available
   (Chrome on Android), else `RelativeOrientationSensor`, else `deviceorientation` events (iOS
   Safari). If none produce data within ~1.5 s (desktop browsers), a drag pad appears instead.
2. **Euler → quaternion.** The W3C convention is intrinsic Z‑X′‑Y″:
   `q = qz(α) ⊗ qx(β) ⊗ qy(γ)` (device → Earth/ENU). Because we build the quaternion from the full
   triple, gimbal lock at β = ±90° (phone upright!) doesn't produce a jump.
3. **Screen compensation.** `q ← q ⊗ qz(−screen.orientation.angle)`.
4. **Recenter.** `q_rel = q_ref⁻¹ ⊗ q` — the rotation since recentering expressed in the phone's own
   frame at that moment. If the phone faced you, its axes coincide with the display's
   (x right, y up, z toward you), so no compass alignment is needed.
5. **Send.** A 24‑byte binary frame (`float32 w,x,y,z` + capture time on the server's clock),
   event-driven with a 60 Hz cap and a trailing send. If the socket has anything buffered the frame
   is *dropped*, never queued — stale orientation is worse than a skipped sample.

### Display

- **Smoothing.** `current ← slerp(current, target, 1 − e^(−dt/τ))`, frame-rate independent,
  τ = 40 ms by default. Before each step the target is flipped to `current`'s hemisphere
  (`dot < 0 ⇒ target = −target`), so the q/−q double cover — including sign flips from Euler
  wrap-around — never makes slerp go the long way.
- **Latency.** Both clients run NTP-style ping/pong against the relay and keep the lowest-RTT
  offset estimate; latency = display's server-clock now − sample's server-clock capture time.

### The Hopf fibration

With q = a + bi + cj + dk ↦ (z₁, z₂) = (a + bi, c + di) ∈ S³ ⊂ ℂ²:

- Hopf map `h(z₁, z₂) = (2 z₁ z̄₂, |z₁|² − |z₂|²) ∈ S²`.
- Fiber over h(q): the great circle `θ ↦ (e^{iθ} z₁, e^{iθ} z₂)`.
- Stereographic projection from (0,0,0,1): `(x₁,x₂,x₃,x₄) ↦ (x₁,x₂,x₃)/(1 − x₄)`.

Scene: the **hero fiber** through q (bold, with a bead *at q itself* — rotating about the phone's
own x‑axis slides q along its fiber, so the bead shows motion the fiber alone can't), plus three
rings of base points around h(q) on S², each lifted to a fiber (inner ring bright, outer rings
fainter). Fibers are colored by their base point (hue = longitude, lightness = latitude). Each
neighbour is phase-aligned to the point nearest q, so beads and vertices move continuously.
The inset (bottom-left) shows S² with h(q) and the base circles.

Performance: all ring fibers share one preallocated `BufferGeometry` rewritten in place (one draw
call); the hero has its own. Each fiber's projection is a planar circle, so the tube frame uses the
plane normal (no twist). Samples that run off toward infinity near the projection pole are
collapsed onto the nearest valid sample (capping the tube with zero-area triangles across the
gap) and faded by distance. ~1–2 ms of CPU per frame for ~70 fibers; geometry is skipped entirely
when nothing changed.

## Project layout

```
shared/          pure TS, unit-tested (Vitest)
  quat.ts        quaternions, W3C ZXY conversion, screen compensation, slerp, recenter
  hopf.ts        Hopf map, fibers, lifts, stereographic projection, base circles, colors
  protocol.ts    binary orientation frame + JSON control messages, room codes
server/
  index.ts       Express + ws on one port (Vite middleware in dev, dist/ in prod)
  relay.ts       rooms, forwarding, heartbeats, clock-sync pongs
  tunnel.ts      `npm run tunnel` (cloudflared quick tunnel, retries on rate limits)
  sim.ts         `npm run sim` fake phone
client/
  index.html / display/   laptop page: renderer, bloom, QR, status, debug, smoothing
  phone.html / phone/     controller page: permission, sensors, sender, UI
  net/socket.ts           reconnecting WebSocket + clock sync
  worlds/World.ts         the World interface
  worlds/hopf/            HopfWorld, FiberTube (in-place tube bundle), Inset (S²)
```

### Adding a world

Implement `World` (`client/worlds/World.ts`):

```ts
interface World {
  name: string; caption: string;
  init(ctx: { scene, camera, renderer }): void;
  update(q: Quat, dt: number, params: { time, connected, controls }): void;
  renderOverlay?(renderer, width, height): void;   // e.g. an inset
  debugInfo?(): string[];
  dispose(): void;
}
```

Register it in `client/worlds/index.ts` and open `/?world=yourname`. Networking, sensors,
smoothing, recenter, orbit mode, bloom and the debug overlay all come for free.

## Scripts

| Script | |
|---|---|
| `npm run dev` | Dev server with hot reload (Vite middleware + relay, one port; `PORT` env to change) |
| `npm run tunnel` | Production build + server + Cloudflare quick tunnel (HTTPS for the phone) |
| `npm run sim` | Fake phone: `npm run sim [ROOM] [http://host:port]` (defaults: newest room, localhost:5173) |
| `npm test` | Unit + relay integration tests |
| `npm run check` | Typecheck, tests, build |
| `npm run build` / `npm start` | Build to `dist/`, serve it |

## Troubleshooting

**The Start button does nothing / "Motion access was denied" (iPhone).**
Modern iOS asks per site, and remembers a *Deny* for the session. Close the tab completely, reopen
the URL, then tap Start → *Allow*. If the prompt never comes back, remove the site's data
(Safari settings → Advanced → Website Data, then search for `trycloudflare`) and try again.
On iOS 12.2–12.x there was instead a global switch: *Settings → Safari → Motion & Orientation Access*.
In-app browsers (e.g. scanning from inside a chat app) may not support the prompt — open in Safari.
The page must be HTTPS and the prompt must come from a tap, which is why there's a Start button.

**"Motion sensors need HTTPS" / drag pad shows up on the phone.**
You opened the phone page over plain `http://` (e.g. a LAN IP). Use the `npm run tunnel` URL.

**Tunnel fails or says 429.**
Cloudflare rate-limits anonymous quick tunnels; the script retries automatically, otherwise wait a
minute. Corporate networks may block cloudflared (outbound QUIC/UDP 7844 or TCP 7844). A fresh
`trycloudflare.com` hostname can take ~10–30 s to resolve — reload if the first load fails.
To use your own install: `CLOUDFLARED_BIN=/path/to/cloudflared npm run tunnel`.

**Orientation drifts or jumps in yaw (Android).**
The absolute sensor uses the magnetometer, which magnets/speakers/laptops disturb. Add
`&sensor=relative` to the phone URL (gyro + accelerometer only), and use Recenter.

**Phone shows "Another phone took over".**
Only one phone per room; the newest one wins. Reload to take control back.

**The display lost the phone after I reloaded it.**
The room code is kept per tab (sessionStorage), so a reload keeps the same room and the phone
reconnects by itself. A *new* tab gets a new code — scan again.

**Low frame rate.** Make sure the browser uses the GPU (`chrome://gpu`). Debug overlay (`D`)
shows fps and the per-frame geometry cost.
