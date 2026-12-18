import { createProvider } from "../provider.js";
import { resolvePaidPlatformModel } from "../platform/platform-models.js";
import type { PlatformProviderConfig } from "../provider/platform-provider.js";
import { createQueryExpansion, type QueryExpand } from "./repo-index/query-expansion.js";

/**
 * Расширение запроса для основного запуска: только платформенная модель `mini` на платном
 * тарифе и только когда у проекта нет своего провайдера (его ключ и трафик не должны уходить на
 * наши модели). Если `mini` не настроена или каталог недоступен — `undefined`, поведение как
 * раньше. Ошибки не валят запуск.
 */
export async function createPlatformQueryExpansion(
  plan: "pro" | "team",
  defaultPlatformConfig: PlatformProviderConfig | null,
  signal?: AbortSignal,
): Promise<QueryExpand | undefined> {
  try {
    const mini = await resolvePaidPlatformModel("mini", plan, defaultPlatformConfig);
    if (!mini) return undefined;
    const provider = createProvider(mini.config);
    return createQueryExpansion(provider, mini.config.model, signal ? { signal } : {});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log("[repo] query expansion: unavailable: " + message.slice(0, 160));
    return undefined;
  }
}
