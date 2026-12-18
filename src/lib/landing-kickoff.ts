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
const FILE_DB = "webnestdev-landing";
const FILE_STORE = "files";
const FILE_KEY = "pending";

type StoredFile = { name: string; type: string; lastModified: number; blob: Blob };
// Запасной путь, если IndexedDB недоступен: файл живёт в памяти до перезагрузки страницы.
let memoryFile: File | null = null;

function openFileDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("no indexedDB")); return; }
    const request = indexedDB.open(FILE_DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(FILE_STORE)) request.result.createObjectStore(FILE_STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Файл с лендинга: сам файл нельзя положить в localStorage, поэтому храним его в IndexedDB. */
export async function saveLandingFile(file: File) {
  memoryFile = file;
  try {
    const db = await openFileDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(FILE_STORE, "readwrite");
      const record: StoredFile = { name: file.name, type: file.type, lastModified: file.lastModified, blob: file };
      tx.objectStore(FILE_STORE).put(record, FILE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {}
}

export async function readLandingFile(): Promise<File | null> {
  try {
    const db = await openFileDb();
    const record = await new Promise<StoredFile | undefined>((resolve, reject) => {
      const tx = db.transaction(FILE_STORE, "readonly");
      const request = tx.objectStore(FILE_STORE).get(FILE_KEY);
      request.onsuccess = () => resolve(request.result as StoredFile | undefined);
      request.onerror = () => reject(request.error);
    });
    db.close();
    if (record?.blob) return new File([record.blob], record.name, { type: record.type, lastModified: record.lastModified });
  } catch {}
  return memoryFile;
}

export async function clearLandingFile() {
  memoryFile = null;
  try {
    const db = await openFileDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(FILE_STORE, "readwrite");
      tx.objectStore(FILE_STORE).delete(FILE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {}
}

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
