import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, CheckCircle2, KeyRound, Mail } from "lucide-react";
import {
  acceptEnterpriseAccess,
  getMyEnterpriseAccess,
  parseEnterpriseAccessToken,
  type EnterpriseAccessState,
} from "../../lib/enterprise-access-api";
import "./enterprise-access.css";

/**
 * Страница `/enterprise`: вход в «Интерпрайз» по ссылке из письма.
 *
 * Доступ не подключает тариф: после активации клиент попадает в «Компании и отделы»,
 * где сам выбирает «Интерпрайз» и выставляет счёт на оплату. Если ссылки нет,
 * её можно вставить вручную — код берётся из адреса письма.
 */
export function EnterpriseAccessScreen({
  token: incomingToken,
  onOpenOrganizations,
}: {
  token?: string | null;
  onOpenOrganizations: () => void;
}) {
  const [token, setToken] = useState((incomingToken ?? "").trim());
  const [input, setInput] = useState("");
  const [access, setAccess] = useState<EnterpriseAccessState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    void getMyEnterpriseAccess()
      .then(data => {
        if (active) setAccess(data.access);
      })
      .catch(() => {
        // Сессия могла истечь: страница всё равно покажет форму активации.
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (incomingToken) setToken(incomingToken.trim());
  }, [incomingToken]);

  async function activate(event?: FormEvent) {
    event?.preventDefault();
    setError("");
    setNotice("");
    const code = parseEnterpriseAccessToken(token);
    if (!code) {
      setError("В ссылке нет кода доступа. Скопируйте ссылку из письма целиком.");
      return;
    }
    setBusy(true);
    try {
      const result = await acceptEnterpriseAccess(code);
      setAccess(result.access);
      setToken("");
      setInput("");
      setNotice("Тариф не подключён: откройте «Компании и отделы», создайте компанию, выберите «Интерпрайз» и выставьте счёт на оплату.");
      try {
        window.history.replaceState(null, "", "/enterprise");
      } catch {
        // Адресная строка недоступна — не мешаем активации.
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось активировать доступ");
    } finally {
      setBusy(false);
    }
  }

  function submitLink(event: FormEvent) {
    event.preventDefault();
    const code = parseEnterpriseAccessToken(input);
    if (!code) {
      setError("Не удалось найти код в ссылке. Вставьте ссылку из письма целиком или сам код.");
      return;
    }
    setError("");
    setNotice("");
    setToken(code);
    try {
      window.history.replaceState(null, "", "/enterprise?token=" + encodeURIComponent(code));
    } catch {
      // Без истории адреса активация всё равно работает по состоянию.
    }
  }

  return <div className="ent-page">
    <header className="ent-top">
      <a className="ent-brand" href="/" aria-label="NestDev">
        <img alt="NESTDEV" src="/landing/nestdev-logo.webp"/>
      </a>
      <a className="ent-home" href="/home">На главную</a>
    </header>
    <main className="ent-main">
      <section className="ent-card">
        <span className="ent-eyebrow"><KeyRound size={13}/> Интерпрайз</span>
        <h1>Вход в «Интерпрайз»</h1>
        <p className="ent-lead">
          Доступ выдаётся по почте после согласования. Он открывает компании и счёт на оплату,
          но не подключает тариф: тариф вы выберете сами в разделе «Оплата и тариф».
        </p>

        {loading && <p className="ent-muted">Проверяем доступ…</p>}

        {!loading && access?.active && <div className="ent-state ent-ok" role="status">
          <CheckCircle2 size={18}/>
          <div>
            <strong>Доступ к «Интерпрайзу» активен</strong>
            <span>Тариф не привязан. Создайте компанию, выберите «Интерпрайз» и выставьте счёт на оплату.</span>
          </div>
        </div>}

        {!loading && access?.active && <button type="button" className="ent-primary" onClick={onOpenOrganizations}>
          Открыть «Компании и отделы» <ArrowRight size={15}/>
        </button>}

        {!loading && !access?.active && token && <form className="ent-form" onSubmit={activate}>
          <p className="ent-muted">Ссылка из письма получена. Активируйте доступ под текущим аккаунтом — почта аккаунта должна совпадать с почтой из письма.</p>
          <button type="submit" className="ent-primary" disabled={busy}>
            {busy ? "Активируем…" : "Активировать доступ"} <ArrowRight size={15}/>
          </button>
        </form>}

        {!loading && !access?.active && !token && <form className="ent-form" onSubmit={submitLink}>
          <label>
            <span>Ссылка или код из письма</span>
            <input value={input} onChange={event => setInput(event.target.value)} placeholder="https://nestdev.ru/enterprise?token=…" autoComplete="off" required/>
          </label>
          <button type="submit" className="ent-primary" disabled={!input.trim()}>
            Продолжить <ArrowRight size={15}/>
          </button>
        </form>}

        {notice && <div className="ent-state ent-ok" role="status">
          <CheckCircle2 size={18}/>
          <div><strong>Доступ открыт</strong><span>{notice}</span></div>
        </div>}
        {error && <div className="ent-error" role="alert">{error}</div>}

        <div className="ent-steps">
          <h2>Как это работает</h2>
          <ol>
            <li><strong>После согласования</strong><span> мы отправляем на вашу почту письмо со ссылкой-доступом.</span></li>
            <li><strong>Войдите или зарегистрируйтесь</strong><span> с той же почтой, на которую выдан доступ.</span></li>
            <li><strong>Откройте «Компании и отделы»</strong><span> создайте компанию, выберите тариф «Интерпрайз» и выставьте счёт на оплату.</span></li>
          </ol>
        </div>
        <p className="ent-help"><Mail size={13}/> Нет доступа или письмо не пришло? Напишите на <a href="mailto:nestdev@mail.ru">nestdev@mail.ru</a> — отправим ссылку заново.</p>
      </section>
    </main>
  </div>;
}
