import { createConversation, createProject, uploadProjectFile, type Project } from "./project-api";
import { uploadProjectMedia } from "./media-api";
import { queuePlannerStart } from "./agent-start";
import { reachGoal } from "./analytics";

export type ProjectStartOptions = {
  name: string;
  /** Задача агенту, которая начнётся сразу после открытия проекта. */
  plannerPrompt?: string;
  /** Подпись первого сообщения в чате. */
  title?: string;
  /** Файлы, прикреплённые на лендинге: загружаются в проект до первого запуска. */
  attachments?: File[];
};

const MEDIA_UPLOAD_BYTES = 300 * 1024;
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;

function readAsBase64(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
    reader.onload = () => {
      const value = String(reader.result ?? "");
      resolve(value.slice(value.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

async function uploadStartAttachment(projectId: string, file: File) {
  const image = file.type.startsWith("image/") || IMAGE_FILE.test(file.name);
  if (file.size > MEDIA_UPLOAD_BYTES) {
    try {
      const result = await uploadProjectMedia(projectId, file);
      return { path: result.publicUrl, remote: true, image };
    } catch {}
  }
  const result = await uploadProjectFile(projectId, { name: file.name, data: await readAsBase64(file) });
  return { path: result.path, remote: false, image };
}

function withStartAttachments(prompt: string | undefined, attachments: Array<{ path: string; remote: boolean; image: boolean }>) {
  if (!attachments.length) return prompt ?? "";
  const list = attachments.map(item => "- " + item.path + (item.remote
    ? item.image ? " (изображение по публичной ссылке)" : " (файл по публичной ссылке)"
    : item.image ? " (изображение в проекте)" : " (файл в проекте)")).join("\n");
  const base = prompt?.trim() ? prompt.trim() + "\n\n" : "";
  return base + "Эти файлы уже доступны:\n" + list;
}

/**
 * Новый проект и его первый чат в одном порядке: главная и знакомство при входе запускают
 * проект одинаково, поэтому запуск живёт здесь, а не в двух экранах.
 *
 * Идентификаторы пишутся в localStorage до открытия рабочей области: она выбирает проект и чат
 * по ним же, так что обновление страницы возвращает в тот же запуск, а не на главную.
 */
export async function startProjectWithAgent({ name, plannerPrompt, title, attachments = [] }: ProjectStartOptions): Promise<Project> {
  const project = await createProject(name);
  const conversation = await createConversation(project.id);
  const uploaded = [];
  for (const file of attachments) uploaded.push(await uploadStartAttachment(project.id, file));
  const prompt = withStartAttachments(plannerPrompt, uploaded);
  if (prompt) {
    // Флаг ставится до открытия рабочей области: её первый кадр уже показывает планирование,
    // а не пустой чат, который через мгновение сменился бы вопросами.
    queuePlannerStart(conversation.id, { prompt, ...(title ? { title } : {}) });
  }
  localStorage.setItem("webnestdev.projectId", project.id);
  localStorage.setItem("webnestdev.projectName", project.name);
  localStorage.setItem("webnestdev.conversationId", conversation.id);
  reachGoal("project_created");
  return project;
}
