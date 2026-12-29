import * as THREE from 'three';

/**
 * Every surface in Hearth Lanes is painted procedurally onto small canvases.
 * No external image assets are downloaded, keeping the experience fast and
 * the art direction consistent.
 */

type Ctx = CanvasRenderingContext2D;

function makeCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available in this browser.');
  return [canvas, ctx];
}

function rng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function toTexture(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.needsUpdate = true;
  return tex;
}

function roundedRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// Wood
// ---------------------------------------------------------------------------

/** Long, narrow maple boards running down the lane (U across, V along). */
export function makeLaneWoodTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 2048);
  const rand = rng(1908);
  const width = 512;
  const height = 2048;
  const boardCount = 39;
  const boardWidth = width / boardCount;
  const base = [183, 124, 65];

  // Warm base coat.
  const baseGrad = ctx.createLinearGradient(0, 0, width, 0);
  baseGrad.addColorStop(0, '#b57a40');
  baseGrad.addColorStop(0.45, '#cb9459');
  baseGrad.addColorStop(0.7, '#c38a50');
  baseGrad.addColorStop(1, '#ad733c');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, width, height);

  for (let b = 0; b < boardCount; b++) {
    const x0 = b * boardWidth;
    const shift = (rand() - 0.5) * 2 * 15;
    const warmth = (rand() - 0.5) * 13;
    const r = Math.min(255, base[0] + shift + warmth);
    const g = Math.min(255, base[1] + shift * 0.72 + warmth * 0.5);
    const bl = Math.min(255, base[2] + shift * 0.4);
    ctx.fillStyle = `rgba(${r | 0}, ${g | 0}, ${bl | 0}, 0.52)`;
    ctx.fillRect(x0, 0, boardWidth + 0.5, height);

    // Fine grain: long, slightly wandering strokes within the board.
    const strokes = 5 + Math.floor(rand() * 5);
    for (let s = 0; s < strokes; s++) {
      const gx = x0 + 1.5 + rand() * (boardWidth - 3);
      const dark = rand() > 0.34;
      ctx.strokeStyle = dark
        ? `rgba(70, 38, 15, ${0.055 + rand() * 0.09})`
        : `rgba(255, 222, 166, ${0.035 + rand() * 0.075})`;
      ctx.lineWidth = 0.5 + rand() * 1.05;
      ctx.beginPath();
      const wobble = (rand() - 0.5) * 2.2;
      const period = 160 + rand() * 260;
      ctx.moveTo(gx, -20);
      for (let y = 0; y <= height + 40; y += 64) {
        const dx = Math.sin((y / period) * Math.PI * 2 + s) * wobble;
        ctx.lineTo(gx + dx, y);
      }
      ctx.stroke();
    }

    // Occasional short darker figure streaks.
    if (rand() > 0.55) {
      const count = 2 + Math.floor(rand() * 3);
      for (let k = 0; k < count; k++) {
        const gy = rand() * height;
        const gl = 40 + rand() * 130;
        ctx.strokeStyle = `rgba(72, 36, 12, ${0.07 + rand() * 0.07})`;
        ctx.lineWidth = 1 + rand() * 1.6;
        ctx.beginPath();
        ctx.moveTo(x0 + 2, gy);
        ctx.bezierCurveTo(x0 + boardWidth * 0.3, gy + 5, x0 + boardWidth * 0.7, gy - 5, x0 + boardWidth - 2, gy + 2);
        ctx.stroke();
        void gl;
      }
    }

    // Dark seam between boards.
    ctx.fillStyle = 'rgba(55, 30, 13, 0.42)';
    ctx.fillRect(x0, 0, 1.15, height);
    ctx.fillStyle = 'rgba(255, 226, 181, 0.1)';
    ctx.fillRect(x0 + 1.15, 0, 0.8, height);
  }

  // Soft vertical light pools — like varnish catching the pendant lamps.
  for (const [cx, alpha] of [
    [width * 0.34, 0.1],
    [width * 0.67, 0.07],
  ] as const) {
    const sheen = ctx.createLinearGradient(cx - 90, 0, cx + 90, 0);
    sheen.addColorStop(0, 'rgba(255, 224, 170, 0)');
    sheen.addColorStop(0.5, `rgba(255, 224, 170, ${alpha})`);
    sheen.addColorStop(1, 'rgba(255, 224, 170, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(cx - 90, 0, 180, height);
  }

  // Subtle overall vignette across the boards.
  const shade = ctx.createLinearGradient(0, 0, width, 0);
  shade.addColorStop(0, 'rgba(45, 24, 10, 0.17)');
  shade.addColorStop(0.15, 'rgba(45, 24, 10, 0)');
  shade.addColorStop(0.85, 'rgba(45, 24, 10, 0)');
  shade.addColorStop(1, 'rgba(45, 24, 10, 0.19)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);

  return toTexture(canvas, 1, 1);
}

/** Wide approach floor with the same maple, a little deeper and more worn. */
export function makeApproachWoodTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 512);
  const rand = rng(1962);
  const width = 512;
  const height = 512;
  const boards = 24;
  const bw = width / boards;
  ctx.fillStyle = '#8f5c32';
  ctx.fillRect(0, 0, width, height);

  for (let b = 0; b < boards; b++) {
    const x0 = b * bw;
    const v = (rand() - 0.5) * 26;
    ctx.fillStyle = `rgba(${152 + v}, ${97 + v * 0.7}, ${52 + v * 0.4}, 0.55)`;
    ctx.fillRect(x0, 0, bw + 0.5, height);
    for (let s = 0; s < 4; s++) {
      const gx = x0 + 2 + rand() * (bw - 4);
      ctx.strokeStyle = rand() > 0.5 ? 'rgba(40, 20, 8, 0.1)' : 'rgba(255, 210, 150, 0.05)';
      ctx.lineWidth = 0.6 + rand() * 1.1;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      for (let y = 0; y <= height; y += 32) {
        ctx.lineTo(gx + Math.sin(y * 0.035 + b) * 1.6, y);
      }
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(35, 18, 8, 0.5)';
    ctx.fillRect(x0, 0, 1.4, height);
  }

  // A few horizontal board ends and soft darkening near the gutters.
  ctx.fillStyle = 'rgba(30, 15, 7, 0.25)';
  for (let b = 0; b < boards; b++) {
    if (rand() > 0.45) {
      const y = 40 + rand() * (height - 80);
      ctx.fillRect(b * bw, y, bw, 1.5);
    }
  }
  return toTexture(canvas, 3.2, 2.4);
}

/** Tongue-and-groove panel for wainscoting and the side of the lane. */
export function makePanelingTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 512);
  const rand = rng(77);
  const width = 256;
  const height = 512;
  const boards = 6;
  const bw = width / boards;
  const base = ctx.createLinearGradient(0, 0, 0, height);
  base.addColorStop(0, '#5c3c25');
  base.addColorStop(1, '#4a2f1d');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, width, height);

  for (let b = 0; b < boards; b++) {
    const x0 = b * bw;
    const v = (rand() - 0.5) * 22;
    ctx.fillStyle = `rgba(${95 + v}, ${61 + v * 0.7}, ${36 + v * 0.45}, 0.45)`;
    ctx.fillRect(x0, 0, bw, height);
    for (let s = 0; s < 7; s++) {
      const gx = x0 + 4 + rand() * (bw - 8);
      ctx.strokeStyle = rand() > 0.45 ? 'rgba(28, 14, 6, 0.16)' : 'rgba(240, 190, 125, 0.07)';
      ctx.lineWidth = 0.7 + rand() * 1.2;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      for (let y = 0; y <= height; y += 46) ctx.lineTo(gx + Math.sin(y * 0.026 + b + s) * 2, y);
      ctx.stroke();
    }
    // Groove + highlight
    ctx.fillStyle = 'rgba(22, 12, 6, 0.55)';
    ctx.fillRect(x0, 0, 2, height);
    ctx.fillStyle = 'rgba(237, 188, 126, 0.12)';
    ctx.fillRect(x0 + 2, 0, 1.4, height);
  }
  return toTexture(canvas, 1, 1);
}

// ---------------------------------------------------------------------------
// The house ball
// ---------------------------------------------------------------------------

export function makeBallTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 256);
  const rand = rng(911);

  // Dark graphite resin with only a small amount of cool tonal variation.
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#292f33');
  grad.addColorStop(0.46, '#202629');
  grad.addColorStop(1, '#14191c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  // Very subdued resin flow: visible in grazing light, never a bright pattern.
  const palette = ['#626b70', '#424b50', '#788187', '#30383d'];
  for (let i = 0; i < 18; i++) {
    const color = palette[Math.floor(rand() * palette.length)];
    const yStart = rand() * 300 - 20;
    const amp = 12 + rand() * 28;
    const freq = 0.006 + rand() * 0.009;
    const phase = rand() * Math.PI * 2;
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.035 + rand() * 0.045;
    ctx.lineWidth = 1.2 + rand() * 5.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let x = -20; x <= 532; x += 10) {
      const y = yStart + Math.sin(x * freq + phase) * amp + Math.sin(x * 0.021 + i) * 6;
      if (x === -20) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Fine, low-contrast resin grain instead of metallic glitter.
  ctx.globalAlpha = 1;
  for (let i = 0; i < 360; i++) {
    const x = rand() * 512;
    const y = rand() * 256;
    const r = 0.3 + rand() * 0.8;
    ctx.fillStyle = rand() > 0.5
      ? 'rgba(178, 188, 193, 0.10)'
      : 'rgba(5, 9, 12, 0.16)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Slightly darker poles keep the sphere from reading as a flat grey disk.
  const shade = ctx.createLinearGradient(0, 0, 0, 256);
  shade.addColorStop(0, 'rgba(4, 7, 9, 0.42)');
  shade.addColorStop(0.24, 'rgba(4, 7, 9, 0)');
  shade.addColorStop(0.78, 'rgba(4, 7, 9, 0)');
  shade.addColorStop(1, 'rgba(4, 7, 9, 0.42)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 512, 256);

  const tex = toTexture(canvas, 1, 1);
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

// ---------------------------------------------------------------------------
// Soft sprites
// ---------------------------------------------------------------------------

export function makeShadowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  g.addColorStop(0, 'rgba(0, 0, 0, 0.62)');
  g.addColorStop(0.45, 'rgba(0, 0, 0, 0.36)');
  g.addColorStop(0.8, 'rgba(0, 0, 0, 0.08)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

export function makeGlowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255, 214, 155, 0.95)');
  g.addColorStop(0.2, 'rgba(255, 186, 108, 0.55)');
  g.addColorStop(0.55, 'rgba(255, 158, 78, 0.14)');
  g.addColorStop(1, 'rgba(255, 140, 60, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// Hand-painted signage and prints
// ---------------------------------------------------------------------------

function drawSpacedText(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  spacing: number,
): void {
  const chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width);
  const total = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
  let cursor = x - total / 2;
  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cursor, y);
    cursor += widths[i] + spacing;
  }
  ctx.textAlign = 'center';
}

/** Main illuminated plaque mounted on the pinsetter hood. */
export function makeSignTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(1024, 300);
  const rand = rng(1962);

  // Deep green enamel with a faint mottled texture.
  const bg = ctx.createLinearGradient(0, 0, 0, 300);
  bg.addColorStop(0, '#15382c');
  bg.addColorStop(0.55, '#0f2b22');
  bg.addColorStop(1, '#0b2019');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1024, 300);
  for (let i = 0; i < 1800; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255, 230, 185, 0.025)' : 'rgba(0, 0, 0, 0.04)';
    ctx.fillRect(rand() * 1024, rand() * 300, 1 + rand() * 2, 1 + rand() * 2);
  }

  // Double brass rule with inset corners.
  ctx.strokeStyle = '#c79554';
  ctx.lineWidth = 5;
  roundedRect(ctx, 20, 18, 984, 264, 12);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(236, 190, 118, 0.55)';
  ctx.lineWidth = 1.6;
  roundedRect(ctx, 32, 30, 960, 240, 8);
  ctx.stroke();

  // Corner diamonds.
  for (const [x, y] of [
    [58, 50],
    [966, 50],
    [58, 250],
    [966, 250],
  ] as const) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#d7a966';
    ctx.fillRect(-5, -5, 10, 10);
    ctx.restore();
  }

  // Title: "Hearth" roman + "Lanes" italic.
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f4dfb7';
  const fontRoman = '600 136px "Fraunces Variable", Georgia, serif';
  const fontItalic = 'italic 500 136px "Fraunces Variable", Georgia, serif';
  ctx.font = fontRoman;
  const w1 = ctx.measureText('Hearth').width;
  ctx.font = fontItalic;
  const w2 = ctx.measureText('Lanes').width;
  const gap = 34;
  const start = 512 - (w1 + gap + w2) / 2;
  ctx.textAlign = 'left';
  ctx.font = fontRoman;
  ctx.fillText('Hearth', start, 132);
  ctx.fillStyle = '#e8b168';
  ctx.font = fontItalic;
  ctx.fillText('Lanes', start + w1 + gap, 132);

  // Subtitle with hairlines.
  ctx.fillStyle = 'rgba(224, 174, 108, 0.85)';
  ctx.fillRect(250, 224, 120, 1.5);
  ctx.fillRect(654, 224, 120, 1.5);
  ctx.font = '500 24px "DM Mono", monospace';
  ctx.fillStyle = '#d9b47f';
  drawSpacedText(ctx, 'EST. 1962  ·  LANE THREE', 512, 226, 5);

  return toTexture(canvas, 1, 1);
}

export type PosterKind = 'cider' | 'league';

export function makePosterTexture(kind: PosterKind): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 720);
  const rand = rng(kind === 'cider' ? 41 : 87);

  if (kind === 'cider') {
    ctx.fillStyle = '#ead8b4';
    ctx.fillRect(0, 0, 512, 720);
    // Paper tooth
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(70, 45, 25, 0.035)' : 'rgba(255, 250, 235, 0.08)';
      ctx.fillRect(rand() * 512, rand() * 720, 1 + rand() * 2, 1 + rand() * 2);
    }
    // Sun disc
    ctx.fillStyle = '#d78a3c';
    ctx.beginPath();
    ctx.arc(256, 268, 148, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#b8692b';
    ctx.beginPath();
    ctx.arc(256, 268, 148, 0.15, Math.PI - 0.15);
    ctx.lineTo(256, 268);
    ctx.fill();

    // Steaming mug, drawn with confident flat shapes.
    ctx.fillStyle = '#10271f';
    roundedRect(ctx, 186, 244, 142, 150, 18);
    ctx.fill();
    ctx.strokeStyle = '#10271f';
    ctx.lineWidth = 20;
    ctx.beginPath();
    ctx.arc(334, 310, 42, -Math.PI * 0.46, Math.PI * 0.46);
    ctx.stroke();
    ctx.fillStyle = '#f0dfbd';
    ctx.fillRect(202, 248, 110, 14);
    // Cinnamon stick
    ctx.save();
    ctx.translate(260, 238);
    ctx.rotate(-0.4);
    ctx.fillStyle = '#8d4a27';
    roundedRect(ctx, -50, -8, 100, 16, 6);
    ctx.fill();
    ctx.restore();
    // Steam curls
    ctx.strokeStyle = 'rgba(234, 216, 180, 0.9)';
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    for (const x of [232, 270, 306]) {
      ctx.beginPath();
      ctx.moveTo(x, 214);
      ctx.bezierCurveTo(x - 18, 190, x + 18, 172, x - 2, 148);
      ctx.stroke();
    }

    ctx.fillStyle = '#10271f';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'italic 600 86px "Fraunces Variable", Georgia, serif';
    ctx.fillText('Hot cider', 256, 474);
    ctx.font = '500 23px "DM Mono", monospace';
    ctx.fillStyle = '#7a4a28';
    drawSpacedText(ctx, 'SPICED  ·  POURED LATE', 256, 548, 5);
    ctx.strokeStyle = 'rgba(16, 39, 31, 0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(120, 598);
    ctx.lineTo(392, 598);
    ctx.stroke();
    ctx.font = 'italic 500 34px "Fraunces Variable", Georgia, serif';
    ctx.fillStyle = '#10271f';
    ctx.fillText('Hearth Lanes', 256, 644);
  } else {
    ctx.fillStyle = '#102a21';
    ctx.fillRect(0, 0, 512, 720);
    // Arched border
    ctx.strokeStyle = '#d5a35f';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(40, 680);
    ctx.lineTo(40, 270);
    ctx.arc(256, 270, 216, Math.PI, 0);
    ctx.lineTo(472, 680);
    ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(213, 163, 95, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(256, 270, 196, Math.PI, 0);
    ctx.stroke();

    // Three stylised pins
    const pin = (x: number, base: number, scale: number, color: string) => {
      ctx.save();
      ctx.translate(x, base);
      ctx.scale(scale, scale);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-22, 0);
      ctx.bezierCurveTo(-34, -50, -27, -92, -12, -122);
      ctx.bezierCurveTo(-22, -160, -15, -195, 0, -195);
      ctx.bezierCurveTo(15, -195, 22, -160, 12, -122);
      ctx.bezierCurveTo(27, -92, 34, -50, 22, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = kind === 'league' ? '#c85a40' : '#b63d2c';
      ctx.fillRect(-15, -150, 30, 7);
      ctx.fillRect(-15, -136, 30, 7);
      ctx.restore();
    };
    pin(166, 512, 0.95, '#ead9b6');
    pin(346, 512, 0.95, '#ead9b6');
    pin(256, 488, 1.05, '#e0a253');

    ctx.fillStyle = '#f1dfbd';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'italic 600 68px "Fraunces Variable", Georgia, serif';
    ctx.fillText('League night', 256, 574);
    ctx.font = '500 24px "DM Mono", monospace';
    ctx.fillStyle = '#dba961';
    drawSpacedText(ctx, 'THURSDAYS  ·  8 O’CLOCK', 256, 626, 4);
    ctx.font = 'italic 500 28px "Fraunces Variable", Georgia, serif';
    ctx.fillStyle = 'rgba(241, 223, 189, 0.8)';
    ctx.fillText('All are welcome', 256, 664);
  }

  const tex = toTexture(canvas, 1, 1);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Tall dusk window for the side wall. */
export function makeWindowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 512);
  const rand = rng(512);
  const g = ctx.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, '#0c1e2c');
  g.addColorStop(0.45, '#183a49');
  g.addColorStop(0.8, '#2e4a4e');
  g.addColorStop(1, '#4f4a3a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 512);

  // Blurred amber lamps outside.
  for (const [x, y, r, a] of [
    [58, 330, 46, 0.38],
    [190, 286, 60, 0.32],
    [120, 410, 72, 0.25],
    [220, 420, 34, 0.3],
  ] as const) {
    const rg = ctx.createRadialGradient(x, y, 1, x, y, r);
    rg.addColorStop(0, `rgba(255, 190, 110, ${a})`);
    rg.addColorStop(1, 'rgba(255, 170, 90, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Rain trails on the glass.
  for (let i = 0; i < 70; i++) {
    const x = rand() * 256;
    const y = rand() * 480;
    const len = 14 + rand() * 70;
    ctx.strokeStyle = `rgba(190, 225, 235, ${0.05 + rand() * 0.12})`;
    ctx.lineWidth = 0.8 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + (rand() - 0.5) * 6, y + len * 0.5, x + (rand() - 0.5) * 4, y + len);
    ctx.stroke();
  }
  // Frosted blur feel near edges.
  const vg = ctx.createLinearGradient(0, 0, 0, 512);
  vg.addColorStop(0, 'rgba(4, 12, 16, 0.4)');
  vg.addColorStop(0.2, 'rgba(4, 12, 16, 0)');
  vg.addColorStop(0.8, 'rgba(4, 12, 16, 0)');
  vg.addColorStop(1, 'rgba(4, 12, 16, 0.35)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, 256, 512);

  const tex = toTexture(canvas, 1, 1);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Small oval plaque for the side wall. */
export function makeLanePlaqueTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 256);
  ctx.fillStyle = '#e9d9b9';
  ctx.fillRect(0, 0, 512, 256);
  const g = ctx.createRadialGradient(256, 128, 20, 256, 128, 300);
  g.addColorStop(0, 'rgba(255, 250, 235, 0.35)');
  g.addColorStop(1, 'rgba(96, 62, 32, 0.22)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#17382d';
  ctx.lineWidth = 5;
  roundedRect(ctx, 18, 18, 476, 220, 8);
  ctx.stroke();
  ctx.fillStyle = '#17382d';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '500 22px "DM Mono", monospace';
  drawSpacedText(ctx, 'YOU ARE BOWLING ON', 256, 68, 5);
  ctx.font = 'italic 600 108px "Fraunces Variable", Georgia, serif';
  ctx.fillText('Lane Three', 256, 154);
  ctx.font = '500 17px "DM Mono", monospace';
  ctx.fillStyle = '#9b5a2d';
  drawSpacedText(ctx, 'KINDLY  RETURN  THE  HOUSE  BALL', 256, 212, 3);

  const tex = toTexture(canvas, 1, 1);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}
