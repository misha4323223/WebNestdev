import { sendMail } from "../mail/mailer.js";

/** Срок действия ссылки-приглашения в «Интерпрайз». */
export const ENTERPRISE_ACCESS_INVITE_TTL_DAYS = 14;

/** Ссылка ведёт на отдельную страницу входа по доступу: `/enterprise?token=...`. */
export function enterpriseAccessLink(baseUrl: string, token: string) {
  const url = new URL("/enterprise", baseUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

export async function sendEnterpriseAccessEmail(input: {
  to: string;
  link: string;
  note?: string;
}): Promise<{ messageId: string }> {
  const note = input.note?.trim();
  return sendMail({
    to: input.to,
    subject: "Доступ к «Интерпрайзу» — NestDev",
    text: [
      "Здравствуйте!",
      "",
      "Вам открыли доступ к «Интерпрайзу» в NestDev.",
      "Доступ не подключает тариф: после входа вы сами откроете «Компании и отделы», выберете тариф «Интерпрайз» и выставите счёт на оплату.",
      "",
      "Чтобы активировать доступ, откройте ссылку и войдите (или зарегистрируйтесь) с этой же почтой:",
      "",
      input.link,
      "",
      `Ссылка действует ${ENTERPRISE_ACCESS_INVITE_TTL_DAYS} дней и срабатывает один раз.`,
      ...(note ? ["", `Комментарий: ${note}`] : []),
      "",
      "Если вы не запрашивали доступ, просто проигнорируйте это письмо.",
      "",
      "— NestDev",
    ].join("\n"),
  });
}
