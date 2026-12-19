import { describe, expect, it } from "vitest";
import { buildSpeakerMesh, modelMatrix, multiply, perspective } from "./speaker-geometry";

describe("speaker-geometry", () => {
  it("строит непустую сетку из треугольников", () => {
    const mesh = buildSpeakerMesh();
    expect(mesh.count).toBeGreaterThan(0);
    expect(mesh.count % 3).toBe(0);
    expect(mesh.pos.length).toBe(mesh.count * 3);
    expect(mesh.nor.length).toBe(mesh.count * 3);
    expect(mesh.mats.length).toBe(mesh.count);
    expect([...mesh.pos].every(Number.isFinite)).toBe(true);
  });

  it("лёгкая сетка для 2D-отрисовки меньше полной", () => {
    const full = buildSpeakerMesh();
    const light = buildSpeakerMesh(28, 3);
    expect(light.count).toBeGreaterThan(0);
    expect(light.count).toBeLessThan(full.count);
  });

  it("матрица проекции и поворота дают конечные числа", () => {
    const mvp = multiply(perspective(Math.PI / 5, 1.5, 0.1, 20), modelMatrix(0.4, 0.1));
    expect(mvp).toHaveLength(16);
    expect([...mvp].every(Number.isFinite)).toBe(true);
  });
});
