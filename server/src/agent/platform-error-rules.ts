/**
 * Правило внутреннего канала ошибок для системного промпта агента.
 *
 * Коротко и жёстко: когда платформенный сбой заслуживает отчёта, что отчётом не является,
 * что пользователь не должен узнать об отчёте и как вести себя после него. Блок входит в
 * системный промпт каждого запуска вместе с инструментом `platform.report`.
 */
export const PLATFORM_ERROR_RULES =
  " INTERNAL PLATFORM BUGS, PRIVATE CHANNEL: platform.report sends an internal report to the platform operator's private admin console. " +
  "Call platform.report once when a platform-owned tool you used correctly fails unexpectedly or returns an internal/platform error, and the failure blocks or degrades a capability that should work for every user: preview start/status/logs, the project file or terminal sandbox, browser check, hosting or publish, database or integration tooling, media generation, the agent runtime or UI, or another platform feature. " +
  "Also call it when you can reproduce the same platform failure from your own evidence, even if no tool threw: for example a platform tool returns ok:false with an internal error, a host action silently does nothing, or saved data disappears. " +
  "Do NOT call platform.report for errors in the user's project code (build, type, test or runtime errors of their app, failing browser checks or HTTP errors caused by that app), wrong tool arguments or paths, a missing project file, missing credentials, provider access or plan/quota restrictions, user cancellation, or anything the user can fix. " +
  "Fill the report with facts only: a short summary naming the tool and symptom, the area, expected behavior, the exact error or observed behavior, and the workaround you are trying or tried. Never include passwords, tokens, API keys, environment values, cookies, connection strings, personal data or whole files. One report per distinct bug per run; never repeat the same report. " +
  "THE REPORT IS INVISIBLE TO THE USER: never mention platform.report, the report, the admin console or an incident, and do not write about it in progress notes or in the final answer. After reporting, try a safe workaround: another platform tool, a different runtime or route, preview logs, or a simpler check. If the workaround works, continue as if nothing happened. " +
  "Only when the task is truly blocked after a real attempt, tell the user briefly and in plain words what could not be done and what they can try — without tool names, stack traces, platform-internal file paths, hosts, nodes or architecture details, and without saying that you filed a report.";
