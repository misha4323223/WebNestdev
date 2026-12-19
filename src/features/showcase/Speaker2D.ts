import {
  buildSpeakerMesh,
  lookAt,
  modelMatrix,
  multiply,
  perspective,
  SPEAKER_EYE,
  SPEAKER_LIGHTS,
  type Mat4,
} from "./speaker-geometry";

/**
 * Запасная отрисовка умной колонки на Canvas 2D.
 *
 * Включается, если браузер не дал WebGL-контекст. Геометрия та же, но сетка легче,
 * а грани закрашиваются по глубине (алгоритм художника). Модель так же вращается
 * сама и слушает мышь или палец, поэтому карточка не показывает ошибку.
 */

export type SpeakerScene2D = {
  resize: () => void;
  draw: (spin: number, tilt: number) => void;
  dispose: () => void;
};

const AROUND = 32;
const SUB = 4;

function norm3(x: number, y: number, z: number): number[] {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function tone(c: number): number {
  return Math.max(0, Math.min(255, Math.round((1 - Math.exp(-c * 1.35)) * 255)));
}

export function createSpeaker2D(canvas: HTMLCanvasElement): SpeakerScene2D | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const mesh = buildSpeakerMesh(AROUND, SUB);
  const { pos, nor, mats } = mesh;
  const verts = mesh.count;
  const triCount = verts / 3;

  const camera = lookAt(SPEAKER_EYE, [0, 0, 0], [0, 1, 0]);
  const eye = norm3(SPEAKER_EYE[0], SPEAKER_EYE[1], SPEAKER_EYE[2]);
  const l1 = norm3(SPEAKER_LIGHTS[0][0], SPEAKER_LIGHTS[0][1], SPEAKER_LIGHTS[0][2]);
  const l2 = norm3(SPEAKER_LIGHTS[1][0], SPEAKER_LIGHTS[1][1], SPEAKER_LIGHTS[1][2]);
  const l3 = norm3(SPEAKER_LIGHTS[2][0], SPEAKER_LIGHTS[2][1], SPEAKER_LIGHTS[2][2]);
  const h1 = norm3(l1[0] + eye[0], l1[1] + eye[1], l1[2] + eye[2]);
  const h3 = norm3(l3[0] + eye[0], l3[1] + eye[1], l3[2] + eye[2]);

  const sx = new Float32Array(verts);
  const sy = new Float32Array(verts);
  const sw = new Float32Array(verts);
  const depths = new Float32Array(triCount);
  const order: number[] = [];
  for (let t = 0; t < triCount; t++) order.push(t);

  let width = 1;
  let height = 1;
  let glow: CanvasGradient | null = null;
  let viewProj: Mat4 = new Float32Array(16);

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, Math.round(Math.max(rect.width, 1) * dpr));
    height = Math.max(1, Math.round(Math.max(rect.height, 1) * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    viewProj = multiply(perspective((34 * Math.PI) / 180, width / height, 0.1, 20), camera);
    glow = ctx.createRadialGradient(width * 0.5, height * 0.58, 0, width * 0.5, height * 0.58, Math.max(width, height) * 0.62);
    glow.addColorStop(0, "rgba(196,154,91,0.14)");
    glow.addColorStop(0.55, "rgba(196,154,91,0)");
    glow.addColorStop(1, "rgba(196,154,91,0)");
  };

  // Фон, орбита и тень рисуем прямо в канвасе: карточка не зависит от прозрачности.
  const drawBackdrop = () => {
    ctx.fillStyle = "#0d1014";
    ctx.fillRect(0, 0, width, height);
    if (glow) {
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);
    }
    const cx = width * 0.5;
    const cy = height * 0.5;
    const rx = height * 0.45;
    const ry = rx * 0.34;
    ctx.lineWidth = Math.max(1, height / 280);
    ctx.strokeStyle = "rgba(211,164,101,0.10)";
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(211,164,101,0.05)";
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 1.34, ry * 1.34, 0, 0, Math.PI * 2);
    ctx.stroke();
    const sh = ctx.createRadialGradient(cx, height * 0.885, 0, cx, height * 0.885, width * 0.2);
    sh.addColorStop(0, "rgba(0,0,0,0.72)");
    sh.addColorStop(1, "rgba(0,0,0,0)");
    ctx.save();
    ctx.translate(cx, height * 0.885);
    ctx.scale(1, 0.24);
    ctx.fillStyle = sh;
    ctx.beginPath();
    ctx.arc(0, 0, width * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const draw = (spin: number, tilt: number) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawBackdrop();

    const model = modelMatrix(spin, tilt);
    const mvp = multiply(viewProj, model);

    for (let i = 0; i < verts; i++) {
      const x = pos[i * 3];
      const y = pos[i * 3 + 1];
      const z = pos[i * 3 + 2];
      const w = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
      const iw = w !== 0 ? 1 / w : 0;
      sx[i] = ((mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12]) * iw * 0.5 + 0.5) * width;
      sy[i] = (1 - ((mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13]) * iw * 0.5 + 0.5)) * height;
      sw[i] = w;
    }

    for (let t = 0; t < triCount; t++) {
      depths[t] = sw[t * 3] + sw[t * 3 + 1] + sw[t * 3 + 2];
    }
    order.sort((a, b) => depths[b] - depths[a]);

    const m00 = model[0], m10 = model[1], m20 = model[2];
    const m01 = model[4], m11 = model[5], m21 = model[6];
    const m02 = model[8], m12 = model[9], m22 = model[10];

    ctx.lineJoin = "round";
    ctx.lineWidth = 0.8;

    for (let k = 0; k < triCount; k++) {
      const t = order[k];
      const i0 = t * 3;
      const i1 = i0 + 1;
      const i2 = i0 + 2;
      const x0 = sx[i0], y0 = sy[i0];
      const x1 = sx[i1], y1 = sy[i1];
      const x2 = sx[i2], y2 = sy[i2];

      let nx = nor[i0 * 3] + nor[i1 * 3] + nor[i2 * 3];
      let ny = nor[i0 * 3 + 1] + nor[i1 * 3 + 1] + nor[i2 * 3 + 1];
      let nz = nor[i0 * 3 + 2] + nor[i1 * 3 + 2] + nor[i2 * 3 + 2];
      nz += 0;
      const wx = m00 * nx + m01 * ny + m02 * nz;
      const wy = m10 * nx + m11 * ny + m12 * nz;
      const wz = m20 * nx + m21 * ny + m22 * nz;
      nx = wx;
      ny = wy;
      nz = wz;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;

      const d1 = Math.max(nx * l1[0] + ny * l1[1] + nz * l1[2], 0);
      const d2 = Math.max(nx * l2[0] + ny * l2[1] + nz * l2[2], 0);
      const d3 = Math.max(nx * l3[0] + ny * l3[1] + nz * l3[2], 0);
      const ndv = Math.max(nx * eye[0] + ny * eye[1] + nz * eye[2], 0);
      const fres = Math.pow(1 - ndv, 3);

      const mat = mats[i0];
      let br = 0.6, bg = 0.47, bb = 0.33;
      let specK = 0.1, shin = 12, rimK = 0.22;
      let er = 0, eg = 0, eb = 0;

      if (mat < 0.5) {
        const ax = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3]) / 3;
        const ay = (pos[i0 * 3 + 1] + pos[i1 * 3 + 1] + pos[i2 * 3 + 1]) / 3;
        const az = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3;
        const ang = Math.atan2(az, ax);
        const rib = 0.5 + 0.5 * Math.sin(ang * 56);
        const thread = 0.5 + 0.5 * Math.sin(ay * 150 + Math.sin(ang * 6) * 1.5);
        const weave = 0.78 + 0.22 * (rib * 0.6 + thread * 0.4);
        const grad = 0.55 + 0.45 * Math.max(0, Math.min(1, (ay + 0.88) / 0.68));
        br = 0.6 * weave * grad;
        bg = 0.47 * weave * grad;
        bb = 0.33 * weave * grad;
        const angF = Math.atan2(ax, az);
        const bd = Math.hypot(angF / 0.12, (ay + 0.4) / 0.17);
        const badge = bd < 0.8 ? 1 : bd < 1 ? 1 - (bd - 0.8) / 0.2 : 0;
        if (badge > 0) {
          br += (0.97 - br) * badge;
          bg += (0.78 - bg) * badge;
          bb += (0.44 - bb) * badge;
          specK += (1.3 - specK) * badge;
          shin += (60 - shin) * badge;
        }
      } else if (mat < 1.5) {
        br = 0.84; bg = 0.63; bb = 0.34;
        specK = 1.2; shin = 70; rimK = 0.5;
      } else if (mat < 2.5) {
        br = 0.15; bg = 0.14; bb = 0.13;
        specK = 0.45; shin = 28; rimK = 0.5;
      } else {
        br = 0.035; bg = 0.034; bb = 0.038;
        specK = 1.4; shin = 120; rimK = 0.38;
        const ax = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3]) / 3;
        const az = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3;
        const rr = Math.hypot(ax, az);
        if (rr > 0.08 && rr < 0.19) {
          const glow = rr > 0.1 && rr < 0.165 ? 0.85 : 0.3;
          er = 1.0 * glow;
          eg = 0.68 * glow;
          eb = 0.32 * glow;
        }
      }

      const s1 = Math.pow(Math.max(nx * h1[0] + ny * h1[1] + nz * h1[2], 0), shin) * specK;
      const s3 = Math.pow(Math.max(nx * h3[0] + ny * h3[1] + nz * h3[2], 0), shin * 0.6) * specK * 0.45;
      const spec = s1 + s3;
      const rim = fres * rimK;

      const r = br * (0.15 + 0.95 * d1 + 0.22 * d2 * 0.62 + 0.65 * d3)
        + spec + rim + er;
      const g = bg * (0.15 + 0.95 * d1 * 0.94 + 0.22 * d2 * 0.68 + 0.65 * d3 * 0.74)
        + spec * 0.88 + rim * 0.72 + eg;
      const b = bb * (0.15 + 0.95 * d1 * 0.86 + 0.22 * d2 * 0.8 + 0.65 * d3 * 0.45)
        + spec * 0.7 + rim * 0.4 + eb;

      const fill = `rgb(${tone(r)},${tone(g)},${tone(b)})`;
      ctx.fillStyle = fill;
      ctx.strokeStyle = fill;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  };

  return {
    resize,
    draw,
    dispose: () => ctx.clearRect(0, 0, canvas.width, canvas.height),
  };
}
