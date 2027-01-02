/**
 * Данные витрины: примеры проектов, которые можно собрать в NestDev.
 *
 * Каждый пример — задача словами, запрос для ИИ-агента и результат. Из этого массива строятся
 * карточки, фильтр, хлебные крошки и JSON-LD `ItemList`, поэтому тексты не расходятся.
 * Сравнений с другими платформами здесь нет — только возможности NestDev.
 */
import type { Locale } from "../../lib/i18n/locale";
import { SHOWCASE_IDEAS_EN, SHOWCASE_PROJECTS_EN } from "./showcase.en";

export type ShowcaseCategory = "site" | "shop" | "app" | "game";

/** Адрес страницы и слаги примеров: по ним же выбирается картинка и якорь карточки. */
export const SHOWCASE_PATH = "/showcase";

export type ShowcaseSlug = "zerno" | "glina" | "kadr" | "lis" | "puls" | "forma";

export type ShowcaseProject = {
  slug: ShowcaseSlug;
  title: string;
  category: ShowcaseCategory;
  /** Короткая подпись над заголовком карточки. */
  tag: string;
  summary: string;
  /** Текст запроса, который показывается в карточке. */
  prompt: string;
  /** Запрос для запуска проекта: та же задача, но без лишних слов для агента. */
  launchPrompt: string;
  /** Что получилось: короткие пункты под запросом. */
  result: string[];
  /** Пример адреса опубликованного сайта для строки браузера в превью. */
  address: string;
  /** Скриншот проекта в `public/showcase`. */
  image: string;
  imageAlt: string;
  /** Близкая посадочная страница: куда идти за подробностями о направлении. */
  landing: string;
  landingLabel: string;
};

export const SHOWCASE_CATEGORIES: { id: ShowcaseCategory | "all"; label: string }[] = [
  { id: "all", label: "Все примеры" },
  { id: "site", label: "Сайты" },
  { id: "shop", label: "Магазины" },
  { id: "app", label: "Приложения" },
  { id: "game", label: "Игры" },
];

export const SHOWCASE_PROJECTS: ShowcaseProject[] = [
  {
    slug: "zerno",
    title: "«Зерно» — кофейня с характером",
    category: "site",
    tag: "Атмосферный лендинг",
    summary: "Тёплый, выразительный сайт для городской кофейни: меню, история обжарки, бронь столика и маршрут до места. Атмосфера бренда — в каждом блоке.",
    prompt: "Создай адаптивный сайт кофейни «Зерно» в тёплой тёмной эстетике. Добавь выразительный первый экран, меню с ценами, историю обжарки, бронь столика, часы работы и карту. Сделай сайт уютным, современным и удобным на телефоне.",
    launchPrompt: "Создай адаптивный сайт кофейни «Зерно» в тёплой тёмной эстетике. Добавь выразительный первый экран, меню с ценами, историю обжарки, бронь столика, часы работы и карту.",
    result: ["Авторский дизайн", "Меню и цены", "Бронь", "Адаптивность"],
    address: "zerno.nestdev.ru",
    image: "/showcase/shot-zerno.webp",
    imageAlt: "Скриншот сайта кофейни Зерно",
    landing: "/landing-ai",
    landingLabel: "Генератор лендингов",
  },
  {
    slug: "glina",
    title: "«Глина» — керамика ручной работы",
    category: "shop",
    tag: "Магазин с каталогом",
    summary: "Небольшой бренд превращается в полноценную онлайн-витрину: коллекции, карточки изделий, корзина, оформление заказа и удобная панель управления.",
    prompt: "Сделай интернет-магазин керамики ручной работы. Нужны каталог по коллекциям, карточки изделий с фотографиями и ценами, поиск, корзина, оформление заказа, хранение заказов в базе и простая админ-панель для управления товарами.",
    launchPrompt: "Создай интернет-магазин керамики ручной работы с каталогом, карточками изделий, поиском, корзиной, оформлением заказа, базой данных и админ-панелью.",
    result: ["Каталог", "Корзина", "База данных", "Админ-панель"],
    address: "glina.nestdev.ru",
    image: "/showcase/shot-glina.webp",
    imageAlt: "Скриншот интернет-магазина Глина",
    landing: "/internet-magazin-ai",
    landingLabel: "Интернет-магазин с ИИ",
  },
  {
    slug: "kadr",
    title: "«Кадр» — портфолио фотографа",
    category: "site",
    tag: "Портфолио и заявки",
    summary: "Работы фотографа становятся цельной историей: крупная галерея, описание подхода, форматы съёмок и форма заявки — без перегруза и лишних деталей.",
    prompt: "Создай стильный сайт-портфолио фотографа. На первом экране — сильный визуальный образ, дальше галерея с категориями, информация обо мне, пакеты съёмок, отзывы и форма записи. Сделай изображения главным элементом и продумай мобильную версию.",
    launchPrompt: "Создай стильный сайт-портфолио фотографа с сильным первым экраном, галереей с категориями, блоком обо мне, пакетами съёмок, отзывами и формой записи. Изображения должны быть главным элементом.",
    result: ["Галерея", "Услуги", "Отзывы", "Форма заявки"],
    address: "kadr.nestdev.ru",
    image: "/showcase/shot-kadr.webp",
    imageAlt: "Скриншот портфолио фотографа Кадр",
    landing: "/sajt-dlya-fotostudii",
    landingLabel: "Сайт для фотостудии",
  },
  {
    slug: "lis",
    title: "«Лис» — маленькое приключение",
    category: "game",
    tag: "Игровая механика",
    summary: "Браузерный платформер с движением, прыжками, сбором предметов, уровнями и рекордами. Игровая идея, которую можно развивать дальше.",
    prompt: "Сделай браузерную 2D-платформенную игру про лиса в сказочном ночном мире. Добавь управление с клавиатуры, прыжки, платформы, сбор светящихся предметов, три уровня, жизни, счёт и таблицу рекордов. Интерфейс должен быть игровым и отзывчивым.",
    launchPrompt: "Сделай браузерную 2D-платформенную игру про лиса в сказочном ночном мире: управление с клавиатуры, прыжки, платформы, сбор предметов, три уровня, жизни, счёт и таблица рекордов.",
    result: ["Управление", "Физика", "Уровни", "Рекорды"],
    address: "lis.nestdev.ru",
    image: "/showcase/shot-lis.webp",
    imageAlt: "Скриншот игры Лис",
    landing: "/sozdat-igru",
    landingLabel: "Создать игру",
  },
  {
    slug: "puls",
    title: "«Пульс» — запись в фитнес-студию",
    category: "app",
    tag: "Сервис для клиентов",
    summary: "Клиент видит расписание, выбирает тренировку и управляет абонементом. Администратор контролирует группы, записи и загрузку залов.",
    prompt: "Разработай веб-приложение для фитнес-студии. Сделай расписание по дням, карточки тренировок с тренером и количеством мест, запись и отмену, личный кабинет с абонементом и административный экран для управления занятиями.",
    launchPrompt: "Разработай веб-приложение для фитнес-студии с расписанием по дням, карточками тренировок, записью и отменой, личным кабинетом с абонементом и админ-панелью.",
    result: ["Расписание", "Запись и отмена", "Личный кабинет", "Управление"],
    address: "pulse.nestdev.ru",
    image: "/showcase/shot-puls.webp",
    imageAlt: "Скриншот приложения Пульс",
    landing: "/sozdat-veb-prilozhenie",
    landingLabel: "Создать веб-приложение",
  },
  {
    slug: "forma",
    title: "«Форма» — интерактивная 3D-витрина",
    category: "app",
    tag: "3D-продуктовый интерфейс",
    summary: "Товар не просто показан на картинке — его можно вращать, рассматривать с разных сторон и выбирать параметры прямо в интерфейсе. В этой демонстрации — умная колонка в интерактивной 3D-сцене.",
    prompt: "Создай современную витрину умной колонки с интерактивной 3D-моделью товара. Пользователь должен вращать модель мышью и пальцем, менять цвет, выбирать комплектацию, видеть цену и добавлять товар в корзину. Сделай эффектную тёмную сцену с мягким светом и адаптивный интерфейс.",
    launchPrompt: "Создай современную витрину умной колонки с интерактивной 3D-моделью товара, вращением мышью и пальцем, выбором цвета и комплектации, ценой и добавлением в корзину.",
    result: ["3D-модель", "Вращение", "Выбор цвета", "Корзина"],
    address: "forma.nestdev.ru",
    image: "/showcase/shot-forma.webp",
    imageAlt: "Скриншот 3D-витрины Форма",
    landing: "/ai-ide",
    landingLabel: "Облачная IDE с ИИ",
  },
];

/** Готовые идеи под полем промпта внизу страницы. */
export const SHOWCASE_IDEAS: { label: string; prompt: string }[] = [
  { label: "Лендинг кофейни", prompt: "Лендинг кофейни с меню и бронью" },
  { label: "Интернет-магазин", prompt: "Интернет-магазин с каталогом и корзиной" },
  { label: "Веб-приложение", prompt: "Веб-приложение с личным кабинетом" },
  { label: "2D-игра", prompt: "Браузерная 2D-игра с уровнями" },
];

export const SHOWCASE_PROMPTS: string[] = SHOWCASE_IDEAS.map(idea => idea.prompt);

const CATEGORY_LABELS_EN: Record<ShowcaseCategory, string> = {
  site: "Website",
  shop: "Online store",
  app: "Web app",
  game: "Game",
};

function normalize(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

export function isShowcasePath(pathname: string): boolean {
  return normalize(pathname) === SHOWCASE_PATH;
}

export function showcaseCategoryLabel(category: ShowcaseCategory, locale: Locale = "ru"): string {
  if (locale === "en") return CATEGORY_LABELS_EN[category];
  return SHOWCASE_CATEGORIES.find(item => item.id === category)?.label ?? "";
}

/** Примеры для фильтра: «all» возвращает все, остальные — только выбранную категорию. */
export function showcaseProjects(category: ShowcaseCategory | "all", locale: Locale = "ru"): ShowcaseProject[] {
  const projects = locale === "en" ? SHOWCASE_PROJECTS_EN : SHOWCASE_PROJECTS;
  return category === "all" ? projects : projects.filter(project => project.category === category);
}

/** Готовые идеи под полем промпта на языке интерфейса. */
export function showcaseIdeas(locale: Locale = "ru"): { label: string; prompt: string }[] {
  return locale === "en" ? SHOWCASE_IDEAS_EN : SHOWCASE_IDEAS;
}
