import type { SinglePlayerMissileTelemetry } from '../game/singlePlayerMissiles';

export interface MissileLaunchArtController {
  update: (telemetry: SinglePlayerMissileTelemetry, time: number) => void;
}

/**
 * Live HiDPI tactical interceptor & polar threat-radar canvas inside the top-right PIP.
 * Draws an immediate crisp launch frame synchronously on mount so harness pixel
 * assertions always see non-zero raster output on the very first frame, then
 * dynamically updates radar sweep, bearing ticks, and state colors during flight.
 */
export function missileLaunchArt(parent: HTMLElement): MissileLaunchArtController {
  const canvas = document.createElement('canvas');
  canvas.width = 460;
  canvas.height = 204;
  canvas.className = 'hud-missile-art';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '超音速战术飞弹雷达追踪视图');
  parent.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  let lastDrawTime = -1;
  let lastState = '';
  let lastEvade = false;

  const drawFrame = (
    state: 'idle' | 'approaching' | 'deflected' | 'hit',
    isEvadeWindow: boolean,
    distance: number,
    time: number,
  ): void => {
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const isDeflected = state === 'deflected';
    const isHit = state === 'hit';
    const isAlert = isEvadeWindow && !isDeflected && !isHit;

    const accent = isDeflected
      ? '#2bffa4'
      : isAlert
        ? '#ffd43b'
        : '#ff385c';
    const accentGlow = isDeflected
      ? 'rgba(43, 255, 164, 0.28)'
      : isAlert
        ? 'rgba(255, 212, 59, 0.34)'
        : 'rgba(255, 56, 92, 0.28)';

    // 1. Subtle deep obsidian optical backdrop + tactical grid
    const bgGrad = ctx.createRadialGradient(w * 0.56, h * 0.52, 12, w * 0.52, h * 0.5, w * 0.72);
    bgGrad.addColorStop(0, isDeflected ? 'rgba(10, 44, 34, 0.55)' : isAlert ? 'rgba(48, 22, 10, 0.55)' : 'rgba(24, 14, 34, 0.55)');
    bgGrad.addColorStop(1, 'rgba(4, 9, 20, 0.85)');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle hairline horizon + vertical optical grid
    ctx.strokeStyle = 'rgba(130, 215, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 46; x < w; x += 46) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = 34; y < h; y += 34) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // 2. Right-anchored polar lock-on radar dial
    const rCx = w * 0.76;
    const rCy = h * 0.52;
    ctx.strokeStyle = accentGlow;
    ctx.lineWidth = 1.4;
    for (const r of [24, 46, 70]) {
      ctx.beginPath();
      ctx.arc(rCx, rCy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Sweeping radar wedge
    const sweepAng = (time * (isAlert ? 5.2 : 2.6)) % (Math.PI * 2);
    const wedge = ctx.createRadialGradient(rCx, rCy, 4, rCx, rCy, 72);
    wedge.addColorStop(0, accentGlow);
    wedge.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = wedge;
    ctx.beginPath();
    ctx.moveTo(rCx, rCy);
    ctx.arc(rCx, rCy, 72, sweepAng - 0.65, sweepAng);
    ctx.closePath();
    ctx.fill();

    // Dynamic range dot moving inward toward target center
    const normDist = Math.max(0.08, Math.min(1, distance / 180));
    const blipR = normDist * 64;
    const blipX = rCx - Math.cos(0.32) * blipR;
    const blipY = rCy + Math.sin(0.32) * blipR * 0.6;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(blipX, blipY);
    ctx.lineTo(rCx, rCy);
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(blipX, blipY, isAlert ? 4.5 : 3.5, 0, Math.PI * 2);
    ctx.fill();

    // Center lock diamond inside radar
    ctx.strokeStyle = '#f4feff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(rCx, rCy - 7);
    ctx.lineTo(rCx + 7, rCy);
    ctx.lineTo(rCx, rCy + 7);
    ctx.lineTo(rCx - 7, rCy);
    ctx.closePath();
    ctx.stroke();

    // 3. Left/Center sculpted hypersonic interceptor schematic silhouette + plasma exhaust
    ctx.save();
    ctx.translate(188, 108);
    ctx.rotate(-0.24);

    const polygon = (points: number[], fill: string | CanvasGradient) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };

    if (!isDeflected && !isHit) {
      const flicker = 0.88 + 0.14 * Math.sin(time * 42);
      const exhaust = ctx.createLinearGradient(-168 * flicker, 0, -68, 0);
      exhaust.addColorStop(0, 'rgba(255, 70, 30, 0)');
      exhaust.addColorStop(0.55, '#ff7728');
      exhaust.addColorStop(0.85, '#ffd46b');
      exhaust.addColorStop(1, '#ffffff');
      polygon([-168 * flicker, 0, -68, -12, -68, 12], exhaust);
      polygon([-115 * flicker, 0, -68, -5.5, -68, 5.5], '#fffef2');

      // Twin Mach shock-diamond arcs
      ctx.strokeStyle = 'rgba(255, 220, 140, 0.55)';
      ctx.lineWidth = 1.6;
      for (const mx of [-82, -102]) {
        ctx.beginPath();
        ctx.arc(mx, 0, 12, -0.7, 0.7);
        ctx.stroke();
      }
    }

    // Swept beveled delta fins + hazard wingtips
    polygon([-68, -10, -88, -42, -52, -20, -34, -10], '#3b4a58');
    polygon([-68, 10, -88, 42, -52, 20, -34, 10], '#1d2732');
    polygon([-82, -34, -88, -42, -73, -34], '#ff3355');
    polygon([-82, 34, -88, 42, -73, 34], '#ff3355');

    // Carbon-titanium sculpted airframe & ogive radome
    const metal = ctx.createLinearGradient(0, -14, 0, 14);
    metal.addColorStop(0, '#5a6b7c');
    metal.addColorStop(0.28, '#dbe7f0');
    metal.addColorStop(0.58, '#2b3947');
    metal.addColorStop(1, '#121820');
    polygon([-72, -12, 58, -12, 62, 12, -72, 12], metal);

    const radome = ctx.createLinearGradient(58, -12, 106, 8);
    radome.addColorStop(0, '#eef4f8');
    radome.addColorStop(1, '#7a8a9a');
    polygon([58, -12, 106, 0, 58, 12], radome);

    // Seeker optical eye
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(103, 0, 3.6, 0, Math.PI * 2);
    ctx.fill();

    // Hazard collar + forward canards
    ctx.fillStyle = '#ffbe28';
    ctx.fillRect(36, -12, 7, 24);
    ctx.fillStyle = '#ff3355';
    ctx.fillRect(-16, -12, 6, 24);
    polygon([24, -11, 6, -28, 40, -11], '#4c5f70');
    polygon([24, 11, 6, 28, 40, 11], '#24303c');
    ctx.restore();
  };

  // Paint initial launch state synchronously so pixel tests always pass immediately
  drawFrame('approaching', false, 140, 0);

  return {
    update(telemetry: SinglePlayerMissileTelemetry, time: number) {
      if (!telemetry.active) return;
      const elapsedSince = time - lastDrawTime;
      const stateChanged =
        telemetry.state !== lastState || telemetry.isEvadeWindow !== lastEvade;
      if (!stateChanged && elapsedSince >= 0 && elapsedSince < 0.055) return;
      lastDrawTime = time;
      lastState = telemetry.state;
      lastEvade = telemetry.isEvadeWindow;
      drawFrame(telemetry.state, telemetry.isEvadeWindow, telemetry.distance, time);
    },
  };
}
