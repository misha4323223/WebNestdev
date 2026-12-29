import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | null };

/**
 * Последний рубеж интерфейса.
 *
 * Без границы ошибки любое исключение в рендере (битый ответ сервера, несовместимый кеш
 * старой вкладки, опечатка в компоненте) оставляет пользователю пустой белый экран без
 * единого слова о том, что случилось. Здесь он видит, что упал именно интерфейс, что данные
 * и код проекта на сервере целы, и кнопку перезагрузки — обычно её достаточно, потому что
 * вкладка подтягивает новую сборку.
 *
 * Граница стоит вокруг всего приложения, поэтому ловит и падение экрана входа: до неё
 * пользователь не увидел бы вообще ничего.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Без этого сообщения разбор начинался бы с догадок: в консоли остаётся сам сбой и
    // стек компонентов, который React передаёт только здесь.
    console.error("[ui] экран упал:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    // Текст ошибки показываем, но коротко: он нужен поддержке, а не как простыня на экране.
    const detail = (error.message || error.name || "неизвестная ошибка").slice(0, 200);
    return (
      <div className="app-error" role="alert">
        <strong>Экран не открылся</strong>
        <span>
          Перед обновлением убедитесь, что важные изменения в проекте сохранены. Это ошибка
          интерфейса, а не вашего проекта: файлы и база на сервере целы. Обновите страницу —
          обычно этого достаточно. Если повторяется, пришлите в поддержку текст ниже.
        </span>
        <code>{detail}</code>
        <button type="button" onClick={() => window.location.reload()}>
          Обновить страницу
        </button>
      </div>
    );
  }
}
