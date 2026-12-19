/**
 * Геометрия и матрицы 3D-колонки. Общие для WebGL-сцены и запасной 2D-отрисовки.
 * Тело — фигура вращения: гладкий профиль из контрольных точек и материал сегмента.
 */

type CtrlPoint = { r: number; y: number; mat: number };

/** Профиль колонки снизу вверх: радиус, высота, материал сегмента. */
const CTRL: CtrlPoint[] = [
  { r: 0.00, y: -0.88, mat: 2 },
  { r: 0.32, y: -0.88, mat: 2 },
  { r: 0.42, y: -0.858, mat: 2 },
  { r: 0.455, y: -0.825, mat: 1 },
  { r: 0.48, y: -0.775, mat: 0 },
  { r: 0.55, y: -0.62, mat: 0 },
  { r: 0.61, y: -0.38, mat: 0 },
  { r: 0.635, y: -0.12, mat: 0 },
  { r: 0.635, y: 0.12, mat: 0 },
  { r: 0.605, y: 0.38, mat: 0 },
  { r: 0.555, y: 0.58, mat: 0 },
  { r: 0.485, y: 0.73, mat: 0 },
  { r: 0.40, y: 0.81, mat: 1 },
  { r: 0.31, y: 0.848, mat: 1 },
  { r: 0.265, y: 0.855, mat: 1 },
  { r: 0.25, y: 0.856, mat: 3 },
  { r: 0.00, y: 0.856, mat: 3 },
];

export type Mat4 = Float32Array;

export type SpeakerMesh = {
  pos: Float32Array;
  nor: Float32Array;
  mats: Float32Array;
  count: number;
};

/** Строит треугольную сетку колонки. `around` — число сегментов по кругу, `sub` — по профилю. */
export function buildSpeakerMesh(around = 72, sub = 8): SpeakerMesh {
  const pos: number[] = [];
  const nor: number[] = [];
  const mats: number[] = [];
  const n = CTRL.length;

  const sample = (i: number, t: number) => {
    const p0 = CTRL[Math.max(0, i - 1)];
    const p1 = CTRL[i];
    const p2 = CTRL[i + 1];
    const p3 = CTRL[Math.min(n - 1, i + 2)];
    const t2 = t * t;
    const t3 = t2 * t;
    const cr = (a: number, b: number, c: number, d: number) =>
      0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
    return {
      r: Math.max(0, cr(p0.r, p1.r, p2.r, p3.r)),
      y: cr(p0.y, p1.y, p2.y, p3.y),
    };
  };

  const push = (ring: { r: number; y: number; nr: number; ny: number }, angle: number, mat: number) => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    pos.push(ring.r * c, ring.y, ring.r * s);
    nor.push(ring.nr * c, ring.ny, ring.nr * s);
    mats.push(mat);
  };

  for (let i = 0; i < n - 1; i++) {
    const mat = CTRL[i].mat;
    const rings: { r: number; y: number; nr: number; ny: number }[] = [];
    for (let s = 0; s <= sub; s++) {
      const t = s / sub;
      const p = sample(i, t);
      const a = sample(i, Math.max(0, t - 0.02));
      const b = sample(i, Math.min(1, t + 0.02));
      let tr = b.r - a.r;
      let ty = b.y - a.y;
      const len = Math.hypot(tr, ty) || 1;
      tr /= len;
      ty /= len;
      rings.push({ r: p.r, y: p.y, nr: ty, ny: -tr });
    }
    for (let s = 0; s < sub; s++) {
      const r0 = rings[s];
      const r1 = rings[s + 1];
      for (let j = 0; j < around; j++) {
        const a0 = (j / around) * Math.PI * 2;
        const a1 = ((j + 1) / around) * Math.PI * 2;
        push(r0, a0, mat);
        push(r0, a1, mat);
        push(r1, a0, mat);
        push(r0, a1, mat);
        push(r1, a1, mat);
        push(r1, a0, mat);
      }
    }
  }
  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    mats: new Float32Array(mats),
    count: mats.length,
  };
}

export function perspective(fovy: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

export function lookAt(eye: number[], center: number[], up: number[]): Mat4 {
  let zx = eye[0] - center[0];
  let zy = eye[1] - center[1];
  let zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz);
  zx /= len;
  zy /= len;
  zz /= len;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz);
  xx /= len;
  xy /= len;
  xz /= len;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/** Матрица поворота вокруг Y (вращение) и X (наклон). */
export function modelMatrix(spin: number, tilt: number): Mat4 {
  const cy = Math.cos(spin);
  const sy = Math.sin(spin);
  const cx = Math.cos(tilt);
  const sx = Math.sin(tilt);
  return new Float32Array([
    cy, sx * sy, -cx * sy, 0,
    0, cx, sx, 0,
    sy, -sx * cy, cx * cy, 0,
    0, 0, 0, 1,
  ]);
}

/** Направление на камеру и три источника света для расчёта цвета граней. */
export const SPEAKER_EYE = [0, 1.5, 4.1];
export const SPEAKER_LIGHTS = [
  [-0.75, 0.75, 0.55],
  [0.85, 0.25, 0.5],
  [0.15, 0.45, -0.9],
];
