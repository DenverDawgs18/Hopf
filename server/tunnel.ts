/**
 * `npm run tunnel`: start the production server and expose it through a
 * Cloudflare quick tunnel (no account needed). The public HTTPS URL is
 * printed and also served at /api/config, so the display's QR code points at
 * the tunnel even if you opened the display on localhost.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import QRCode from 'qrcode';
import { bin as packagedBin, install, Tunnel, use } from 'cloudflared';
import { startServer } from './index.js';

function systemCloudflared(): string | null {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const p = execFileSync(cmd, ['cloudflared'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
    return p || null;
  } catch {
    return null;
  }
}

async function resolveBinary(): Promise<string> {
  if (process.env.CLOUDFLARED_BIN && existsSync(process.env.CLOUDFLARED_BIN)) return process.env.CLOUDFLARED_BIN;
  const sys = systemCloudflared();
  if (sys) return sys;
  if (!existsSync(packagedBin)) {
    console.log('  cloudflared not found — downloading it once (via the `cloudflared` npm package)…');
    await install(packagedBin);
  }
  return packagedBin;
}

async function main() {
  const running = await startServer({ dev: false });
  const local = `http://localhost:${running.port}`;
  console.log(`\n  Server up at ${local} — opening a Cloudflare quick tunnel…`);

  const binPath = await resolveBinary();
  use(binPath);
  console.log(`  using ${binPath}`);
  let announced = false;
  let attempt = 0;
  let current: Tunnel | null = null;

  const open = () => {
    attempt++;
    const t = Tunnel.quick(local);
    current = t;
    // Keep cloudflared's chatter quiet unless something goes wrong.
    const logTail: string[] = [];
    const keep = (d: string) => {
      logTail.push(...d.split(/\r?\n/).filter(Boolean));
      if (logTail.length > 30) logTail.splice(0, logTail.length - 30);
    };
    t.on('stdout', keep);
    t.on('stderr', keep);
    t.on('error', (e) => console.error('[tunnel]', e.message));

    t.on('url', async (url) => {
      if (announced || !/trycloudflare\.com/.test(url)) return;
      announced = true;
      running.setPublicUrl(url);
      const qr = await QRCode.toString(url, { type: 'terminal', small: true });
      console.log('\n  ─────────────────────────────────────────────────────────');
      console.log(`  Public URL:  ${url}`);
      console.log('  1. Open that URL on your laptop (the display).');
      console.log('  2. Scan the QR code shown on the display with your phone.');
      console.log(`     (Or open ${local} — the QR there points at the tunnel too.)`);
      console.log('  A brand-new tunnel can take ~10–30 s to resolve; reload if the first load fails.');
      console.log('  ─────────────────────────────────────────────────────────\n');
      console.log(qr);
    });

    t.on('exit', (code) => {
      if (shuttingDown) return;
      const rateLimited = logTail.some((l) => /\b429\b|Too Many Requests/i.test(l));
      if (!announced && rateLimited && attempt < 4) {
        const wait = 4 * 2 ** (attempt - 1);
        console.log(`  Cloudflare is rate-limiting quick tunnels (429). Retrying in ${wait} s… (${attempt}/3)`);
        setTimeout(open, wait * 1000);
        return;
      }
      console.log(`\n[tunnel] cloudflared exited (code ${code}).`);
      console.log('  Last cloudflared output:\n    ' + logTail.slice(-6).map((l) => l.slice(0, 200)).join('\n    '));
      if (!announced) {
        console.log('\n  Troubleshooting: check your internet connection / firewall (cloudflared needs outbound');
        console.log('  HTTPS and QUIC/UDP 7844); if you see 429, wait a minute and retry.');
        console.log('  The local server still works for laptop-only testing: npm run dev, then npm run sim.');
      }
      running.close().finally(() => process.exit(code ?? 1));
    });
  };
  let shuttingDown = false;
  open();

  const shutdown = () => {
    shuttingDown = true;
    current?.stop();
    running.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
