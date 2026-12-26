import type { Provider } from "./provider-types.js";
import { OpenAICompatibleProvider } from "./openai-compatible-provider.js";
import { RoutedProvider } from "./routed-provider.js";
import { isUpstreamRouted, type UpstreamRouting } from "./upstream-routing.js";
import { safeUserFetch } from "../security/safe-user-fetch.js";

export type { Provider,ProviderChunk,ProviderStreamOptions,ProviderToolCall,UpstreamProviderRequest } from "./provider-types.js";
export type { UpstreamRouting, UpstreamRoutingMode, UpstreamMaxPrice } from "./upstream-routing.js";

export type ProviderConfig = {
  provider: string;
  baseUrl: string;
  token?: string;
  model?: string;
  /** Выбор upstream-провайдера внутри шлюза; пусто/auto — шлюз выбирает сам. */
  routing?: UpstreamRouting;
};

export type ProviderOptions = {
  /** Адрес и ключ ввёл пользователь: проверять DNS, закреплять IP и запрещать редиректы. */
  userAddress?: boolean;
  /** Подмена fetch для тестов; для пользовательского адреса подставляется `safeUserFetch`. */
  fetch?: typeof fetch;
};

export function createProvider(config?: Partial<ProviderConfig>, options: ProviderOptions = {}): Provider {
  const base = config?.baseUrl?.trim();
  if (!base) {
    throw new Error("Base URL модели агента не настроен для этого проекта");
  }
  const fetchImpl = options.fetch ?? (options.userAddress ? safeUserFetch : undefined);
  const routing = config?.routing;
  if (routing && isUpstreamRouted(routing)) {
    return new RoutedProvider(base, config?.token, routing, fetchImpl
      ? { create: endpoint => new OpenAICompatibleProvider(endpoint.baseUrl, endpoint.token, fetchImpl) }
      : {});
  }
  return new OpenAICompatibleProvider(base, config?.token, fetchImpl);
}
