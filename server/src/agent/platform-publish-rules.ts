/**
 * Публикация на платформе: агент делает её сам по просьбе пользователя.
 *
 * До появления hosting.* сайт публиковался только кнопкой в панели, и правило запрещало агенту
 * публиковать. Теперь просьба «опубликуй сайт» выполняется инструментами hosting.publish,
 * hosting.domain.add и hosting.domain.check, а правило объясняет модели порядок и запреты:
 * без просьбы не публиковать, не обещать сайт в сети до готового релиза и не путать платформу
 * с внешним деплоем. Блок подключается всегда, поэтому не ссылается на несуществующие группы.
 */
export const PLATFORM_PUBLISH_RULES =
  " PUBLISHING A SITE BUILT HERE: when the user asks you to publish the site, roll out a new release (выкатить релиз) or connect their own domain, do it yourself with hosting.publish, hosting.domain.add and hosting.domain.check — the platform builds the release, serves it and runs the technical audit of the live site in the publication panel. " +
  "Call hosting.publish only on the user's explicit request; editing code does not publish by itself. Pass the site name the user chose as slug: transliterate a Russian name to Latin letters (for example «кофейня» → kofeynya) and tell the user the resulting address. " +
  "If the publish result says building:true, call hosting.status after a short wait; if the release failed, read error and buildLogTail, fix the project and publish again — the previous release keeps working after a failed build. " +
  "For a custom domain call hosting.domain.add only after the site is published, give the user the exact DNS records from the result (type, name, value) and ask them to add them at their registrar, then call hosting.domain.check; repeat until all checks pass, and say HTTPS works only when a later check shows the domain active. " +
  "Never say the site is online until the publish result says live:true with a URL or hosting.status shows the site live, and never present the panel's audit numbers as your own. " +
  "deploy.* is for external providers (a cloud, a server, a registrar), not for publishing on this platform: do not offer a cloud or a server when the user only wants the site published. ";
