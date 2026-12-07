/**
 * Владелец «платформа»: аккаунт без пользователя.
 *
 * Режим `account` при удалении аккаунта оставляет проекты, сайты и файлы живыми: они переходят
 * платформе. Заводить для этого строку в `users` нельзя — её пришлось бы скрывать из входов,
 * списков и статистики, а удалять её будет некому. Поэтому владелец задан строковой константой,
 * и `transferProjects` принимает её без проверки «получатель существует».
 */
export const PLATFORM_OWNER_ID = "platform";

/** Подпись владельца в ответах и журнале: почты у платформы нет. */
export function platformOwnerEmail() {
  return "platform@webnestdev.local";
}

export function isPlatformOwner(userId: string) {
  return userId === PLATFORM_OWNER_ID;
}
