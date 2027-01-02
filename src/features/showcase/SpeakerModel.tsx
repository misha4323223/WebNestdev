import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { createSpeaker2D } from "./Speaker2D";
import { buildSpeakerMesh, lookAt, modelMatrix, multiply, perspective, type Mat4 } from "./speaker-geometry";

/**
 * Настоящая 3D-модель умной колонки на WebGL без внешних библиотек.
 *
 * Тело — фигура вращения: гладкий профиль из контрольных точек, тканевая
 * обивка с плетёным узором, золотой ободок, тёмное основание и глянцевая
 * верхняя панель со светящимся кольцом. Сцена освещается тремя источниками,
 * поэтому объём виден с любого угла. Модель вращается сама и слушает мышь/палец.
 */

const VERTEX = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute float aMat;
uniform mat4 uModel;
uniform mat4 uViewProj;
varying vec3 vN;
varying vec3 vWorld;
varying vec3 vObj;
varying float vMat;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vN = (uModel * vec4(aNormal, 0.0)).xyz;
  vObj = aPos;
  vMat = aMat;
  gl_Position = uViewProj * world;
}
`;

const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 vN;
varying vec3 vWorld;
varying vec3 vObj;
varying float vMat;
uniform vec3 uEye;
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uEye - vWorld);
  vec3 L1 = normalize(vec3(-0.75, 0.75, 0.55));
  vec3 L2 = normalize(vec3(0.85, 0.25, 0.5));
  vec3 L3 = normalize(vec3(0.15, 0.45, -0.9));
  float d1 = max(dot(N, L1), 0.0);
  float d2 = max(dot(N, L2), 0.0);
  float d3 = max(dot(N, L3), 0.0);
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  float m = floor(vMat + 0.5);
  vec3 base = vec3(0.5);
  float spec = 0.1;
  float shin = 20.0;
  vec3 emissive = vec3(0.0);
  if (m < 0.5) {
    float ang = atan(vObj.z, vObj.x);
    float rib = 0.5 + 0.5 * sin(ang * 124.0);
    float thread = 0.5 + 0.5 * sin(vObj.y * 150.0 + sin(ang * 6.0) * 1.5);
    float weave = mix(0.76, 1.0, rib * 0.6 + thread * 0.4);
    float grain = 0.93 + 0.07 * hash(floor(vec2(ang * 60.0, vObj.y * 70.0)));
    base = vec3(0.60, 0.47, 0.33) * weave * grain;
    base *= mix(0.55, 1.0, smoothstep(-0.88, -0.2, vObj.y));
    // Золотая нашивка спереди: она показывает вращение модели.
    float angF = atan(vObj.x, vObj.z);
    float badge = 1.0 - smoothstep(0.8, 1.0, length(vec2(angF / 0.12, (vObj.y + 0.40) / 0.17)));
    base = mix(base, vec3(0.97, 0.78, 0.44), badge);
    spec = mix(0.10, 1.3, badge);
    shin = mix(12.0, 60.0, badge);
  } else if (m < 1.5) {
    base = vec3(0.84, 0.63, 0.34);
    spec = 1.2;
    shin = 70.0;
  } else if (m < 2.5) {
    base = vec3(0.15, 0.14, 0.13);
    spec = 0.45;
    shin = 28.0;
  } else {
    base = vec3(0.035, 0.034, 0.038);
    spec = 1.4;
    shin = 120.0;
    float rr = length(vObj.xz);
    float ring = smoothstep(0.10, 0.12, rr) * (1.0 - smoothstep(0.145, 0.165, rr));
    emissive = vec3(1.0, 0.68, 0.32) * ring * 1.1;
  }
  vec3 H1 = normalize(L1 + V);
  vec3 H3 = normalize(L3 + V);
  float s1 = pow(max(dot(N, H1), 0.0), shin) * spec;
  float s3 = pow(max(dot(N, H3), 0.0), shin * 0.6) * spec * 0.45;
  float rimK = m < 0.5 ? 0.22 : (m > 2.5 ? 0.38 : 0.5);
  vec3 col = base * (0.15
    + 0.95 * d1 * vec3(1.0, 0.94, 0.86)
    + 0.22 * d2 * vec3(0.62, 0.68, 0.80)
    + 0.65 * d3 * vec3(1.0, 0.74, 0.45));
  col += vec3(1.0, 0.88, 0.70) * (s1 + s3);
  col += vec3(1.0, 0.72, 0.40) * fres * rimK;
  col += emissive;
  col = vec3(1.0) - exp(-col * 1.35);
  gl_FragColor = vec4(col, 1.0);
}
`;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

type SpeakerScene = {
  gl?: WebGLRenderingContext | null;
  resize: () => void;
  draw: (spin: number, tilt: number) => void;
  dispose: () => void;
};

/** Создаёт WebGL-сцену на канвасе. Возвращает null, если контекст или шейдеры недоступны. */
function createScene(canvas: HTMLCanvasElement): SpeakerScene | null {
  const attrs: WebGLContextAttributes = {
    antialias: true,
    alpha: true,
    depth: true,
    powerPreference: "default",
    failIfMajorPerformanceCaveat: false,
  };
  const gl = (canvas.getContext("webgl", attrs)
    || canvas.getContext("experimental-webgl", attrs)) as WebGLRenderingContext | null;
  if (!gl || gl.isContextLost()) return null;

  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }

  const mesh = buildSpeakerMesh();
  const makeBuffer = (data: Float32Array, size: number) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return { buffer, size };
  };
  const buffers = [
    { ...makeBuffer(mesh.pos, 3), loc: gl.getAttribLocation(program, "aPos") },
    { ...makeBuffer(mesh.nor, 3), loc: gl.getAttribLocation(program, "aNormal") },
    { ...makeBuffer(mesh.mats, 1), loc: gl.getAttribLocation(program, "aMat") },
  ];

  const uModel = gl.getUniformLocation(program, "uModel");
  const uViewProj = gl.getUniformLocation(program, "uViewProj");
  const uEye = gl.getUniformLocation(program, "uEye");
  const eye = [0, 1.5, 4.1];
  const camera = lookAt(eye, [0, 0, 0], [0, 1, 0]);
  let viewProj: Mat4 = new Float32Array(16);

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(Math.max(rect.width, 1) * dpr));
    const height = Math.max(1, Math.round(Math.max(rect.height, 1) * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    viewProj = multiply(perspective((34 * Math.PI) / 180, width / height, 0.1, 20), camera);
  };

  gl.enable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.clearColor(0, 0, 0, 0);

  const draw = (spin: number, tilt: number) => {
    if (gl.isContextLost()) return;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    for (const item of buffers) {
      if (item.loc < 0) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, item.buffer);
      gl.enableVertexAttribArray(item.loc);
      gl.vertexAttribPointer(item.loc, item.size, gl.FLOAT, false, 0, 0);
    }
    gl.uniformMatrix4fv(uModel, false, modelMatrix(spin, tilt));
    gl.uniformMatrix4fv(uViewProj, false, viewProj);
    gl.uniform3fv(uEye, eye);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
  };

  const dispose = () => {
    if (gl.isContextLost()) return;
    for (const item of buffers) gl.deleteBuffer(item.buffer);
    gl.deleteProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  };

  return { gl, resize, draw, dispose };
}

export function SpeakerModel() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const view = useRef({ spin: -0.45, tilt: 0.03, vel: 0, dragging: false, x: 0, y: 0, idle: 0 });

  function beginDrag(x: number, y: number) {
    const s = view.current;
    s.dragging = true;
    s.x = x;
    s.y = y;
    s.vel = 0;
    s.idle = 0;
  }

  function dragTo(x: number, y: number) {
    const s = view.current;
    if (!s.dragging) return;
    const dx = x - s.x;
    const dy = y - s.y;
    s.spin += dx * 0.009;
    s.vel = dx * 0.009;
    s.tilt = Math.max(-0.35, Math.min(0.35, s.tilt + dy * 0.004));
    s.x = x;
    s.y = y;
  }

  function down(event: ReactPointerEvent<HTMLCanvasElement>) {
    beginDrag(event.clientX, event.clientY);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: ReactPointerEvent<HTMLCanvasElement>) {
    dragTo(event.clientX, event.clientY);
  }

  function up(event: ReactPointerEvent<HTMLCanvasElement>) {
    view.current.dragging = false;
    view.current.idle = 0;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    let scene: SpeakerScene | null = null;
    let observer: ResizeObserver | null = null;
    let raf = 0;
    let retry = 0;
    let attempts = 0;
    let lostTimer = 0;
    let flat: {
      canvas: HTMLCanvasElement;
      scene: SpeakerScene;
      observer: ResizeObserver | null;
      detach: () => void;
      raf: number;
      resume: () => void;
    } | null = null;
    // Модель рисуется только пока она на экране: постоянная отрисовка тормозила прокрутку всей страницы.
    let visible = true;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const stopLoop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    const clearScene = () => {
      stopLoop();
      observer?.disconnect();
      observer = null;
      scene?.dispose();
      scene = null;
    };

    const stopFlat = () => {
      if (!flat) return;
      if (flat.raf) cancelAnimationFrame(flat.raf);
      flat.observer?.disconnect();
      flat.scene.dispose();
      flat.detach();
      flat.canvas.remove();
      flat = null;
    };

    const advance = () => {
      const s = view.current;
      if (!s.dragging) {
        s.spin += s.vel;
        s.vel *= 0.94;
        s.idle += 1;
        if (!reduced && s.idle > 45) s.spin += 0.0075;
      }
    };

    const frame = () => {
      raf = 0;
      if (disposed || !scene || !visible) return;
      raf = requestAnimationFrame(frame);
      advance();
      scene.draw(view.current.spin, view.current.tilt);
    };

    // Запасной вариант, если WebGL недоступен: та же колонка на Canvas 2D.
    const startFlat = () => {
      if (disposed || flat || scene) return;
      const parent = canvas.parentElement;
      if (!parent) return;
      // Новый канвас: старый может быть занят потерянным WebGL-контекстом.
      const flatCanvas = document.createElement("canvas");
      flatCanvas.className = "speaker-canvas speaker-2d";
      flatCanvas.setAttribute("role", "img");
      flatCanvas.setAttribute("aria-label", "3D-модель умной колонки: вращайте мышью или пальцем");
      flatCanvas.textContent = "3D-модель умной колонки";
      parent.appendChild(flatCanvas);
      const flatScene = createSpeaker2D(flatCanvas);
      if (!flatScene) {
        flatCanvas.remove();
        return;
      }
      flatScene.resize();
      const flatObserver = typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => flatScene.resize())
        : null;
      flatObserver?.observe(flatCanvas);
      const onDown = (event: PointerEvent) => {
        beginDrag(event.clientX, event.clientY);
        flatCanvas.setPointerCapture(event.pointerId);
      };
      const onMove = (event: PointerEvent) => dragTo(event.clientX, event.clientY);
      const onUp = (event: PointerEvent) => {
        view.current.dragging = false;
        view.current.idle = 0;
        if (flatCanvas.hasPointerCapture(event.pointerId)) flatCanvas.releasePointerCapture(event.pointerId);
      };
      flatCanvas.addEventListener("pointerdown", onDown);
      flatCanvas.addEventListener("pointermove", onMove);
      flatCanvas.addEventListener("pointerup", onUp);
      flatCanvas.addEventListener("pointercancel", onUp);
      flat = {
        canvas: flatCanvas,
        scene: flatScene,
        observer: flatObserver,
        raf: 0,
        resume: () => {
          if (flat && !flat.raf) flat.raf = requestAnimationFrame(flatFrame);
        },
        detach: () => {
          flatCanvas.removeEventListener("pointerdown", onDown);
          flatCanvas.removeEventListener("pointermove", onMove);
          flatCanvas.removeEventListener("pointerup", onUp);
          flatCanvas.removeEventListener("pointercancel", onUp);
        },
      };
      const flatFrame = () => {
        if (disposed || !flat || flat.canvas !== flatCanvas) return;
        flat.raf = 0;
        if (!visible) return;
        flat.raf = requestAnimationFrame(flatFrame);
        advance();
        flatScene.draw(view.current.spin, view.current.tilt);
      };
      flat.raf = requestAnimationFrame(flatFrame);
    };

    function onWindowResize() {
      scene?.resize();
      flat?.scene.resize();
    }

    const start = () => {
      if (disposed) return;
      clearScene();
      window.clearTimeout(retry);
      const next = createScene(canvas);
      if (!next) {
        // Контекст может освободиться не сразу: пробуем ещё несколько раз.
        if (attempts < 6) {
          attempts += 1;
          retry = window.setTimeout(start, 300);
        } else {
          startFlat();
        }
        return;
      }
      attempts = 0;
      stopFlat();
      window.clearTimeout(lostTimer);
      scene = next;
      scene.resize();
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => scene?.resize());
        observer.observe(canvas);
      } else {
        window.addEventListener("resize", onWindowResize);
      }
      raf = requestAnimationFrame(frame);
    };

    const onLost = (event: Event) => {
      event.preventDefault();
      clearScene();
      // Если браузер не вернул контекст, показываем модель в запасной 2D-отрисовке.
      window.clearTimeout(lostTimer);
      lostTimer = window.setTimeout(() => {
        if (!disposed && !scene) startFlat();
      }, 900);
    };

    const onRestored = () => {
      attempts = 0;
      window.clearTimeout(lostTimer);
      stopFlat();
      start();
    };

    const onVisibility = (entries: IntersectionObserverEntry[]) => {
      visible = entries[entries.length - 1]?.isIntersecting ?? true;
      if (!visible) return;
      if (scene && !raf) raf = requestAnimationFrame(frame);
      flat?.resume();
    };
    const inView = typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(onVisibility, { rootMargin: "100px" })
      : null;
    inView?.observe(canvas);

    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    start();

    return () => {
      disposed = true;
      inView?.disconnect();
      window.clearTimeout(retry);
      window.clearTimeout(lostTimer);
      window.removeEventListener("resize", onWindowResize);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      const gl = scene?.gl ?? null;
      clearScene();
      stopFlat();
      // Освобождаем WebGL-контекст после ухода со страницы: на мобильных браузерах
      // число контекстов ограничено, и без этого модель может открыться пустой.
      if (gl) {
        window.setTimeout(() => {
          if (canvas.isConnected) return;
          gl.getExtension("WEBGL_lose_context")?.loseContext();
        }, 1000);
      }
    };
  }, []);

  return <canvas
    ref={canvasRef}
    className="speaker-canvas"
    role="img"
    aria-label="3D-модель умной колонки: вращайте мышью или пальцем"
    onPointerDown={down}
    onPointerMove={move}
    onPointerUp={up}
    onPointerCancel={up}>
    3D-модель умной колонки
  </canvas>;
}
