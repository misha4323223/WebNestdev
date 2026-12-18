/**
 * Запрос, который гость написал на главной до входа.
 *
 * Пока человек регистрируется или входит (в том числе через Яндекс ID / VK ID с переходом
 * на другую страницу), запрос лежит в localStorage. После входа AuthGate создаёт проект и
 * сразу запускает планировщика с этим запросом, а хранилище очищается. Старый забытый запрос
 * через сутки не должен неожиданно создать проект, поэтому у записи есть срок жизни.
 */
export type LandingKickoff = {
  prompt: string;
  /** Выбранный формат («Сайт», «3D-игра» и т. п.), если человек его отметил. */
  kind?: string;
  createdAt: number;
};

const KEY = "webnestdev.landingKickoff";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function saveLandingKickoff(prompt: string, kind?: string) {
  const text = prompt.trim();
  if (!text) return;
  try {
    const value: LandingKickoff = {
      prompt: text,
      ...(kind ? { kind } : {}),
      createdAt: Date.now(),
    };
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {}
}

export function readLandingKickoff(): LandingKickoff | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LandingKickoff>;
    const prompt = typeof parsed.prompt === "string" ? parsed.prompt.trim() : "";
    const createdAt = typeof parsed.createdAt === "number" ? parsed.createdAt : 0;
    if (!prompt || !createdAt || Date.now() - createdAt > MAX_AGE_MS) {
      localStorage.removeItem(KEY);
      return null;
    }
    const kind = typeof parsed.kind === "string" && parsed.kind.trim() ? parsed.kind.trim() : undefined;
    return { prompt, ...(kind ? { kind } : {}), createdAt };
  } catch {
    return null;
  }
}

export function clearLandingKickoff() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
