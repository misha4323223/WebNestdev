/**
 * Словесный знак NestDev — та же картинка, что в шапке рабочей области. Ставится вместо
 * эмблемы с подписью «NestDev»: имя уже нарисовано внутри изображения.
 *
 * Три размера: обычный для шапок блога и документов, мелкий для подвалов, крупный для экрана
 * входа. Размеры задаёт styles.css, чтобы на телефоне знак уменьшался вместе с остальной шапкой.
 */
export function BrandWordmark({ size = "md", alt = "NestDev", className }: {
  size?: "sm" | "md" | "lg";
  alt?: string;
  className?: string;
}) {
  return <img
    className={"brand-wordmark" + (size === "md" ? "" : " is-" + size) + (className ? " " + className : "")}
    src="/brand/nestdev-wordmark.webp"
    width="562"
    height="96"
    alt={alt}
    decoding="async"/>;
}
