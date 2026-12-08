import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, KeyRound, UploadCloud } from "lucide-react";
import type { BrandId } from "../../components/BrandLogo";
import { openImportedProject } from "../../lib/project-api";
import { queuePlannerStart } from "../../lib/agent-start";
import { importedRepositoryKickoff } from "../../lib/repo-kickoff";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import { ConnectorCard, type ConnectorStatus } from "../integrations/ConnectorCard";
import type { ConnectorSurface } from "../github/GitHubConnect";

type RepoProviderId = "gitverse" | "sourcecraft";

type Repository = {
  id: string;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  url: string;
  isPrivate?: boolean;
};

type Status = {
  connected?: boolean;
  login?: string | null;
  configured?: boolean;
  callbackUrl?: string;
  tokenUrl?: string;
  error?: string;
};

/**
 * Настройки карточек. Маршруты у GitVerse и SourceCraft одинаковые (один адаптер на сервере),
 * поэтому карточка одна: различаются имя, ссылка на выдачу токена и наличие OAuth-кнопки.
 */
const PROVIDERS: Record<RepoProviderId, {
  name: string;
  api: string;
  /** Страница, где пользователь создаёт токен: ссылка «Где взять токен». */
  tokenUrl: string;
  oauth: boolean;
  /** Официальный знак хостинга в плитке карточки. */
  logo: BrandId;
}> = {
  gitverse: {
    name: "GitVerse",
    logo: "gitverse",
    api: "/api/gitverse",
    tokenUrl: "https://gitverse.ru/user/settings/tokens",
    oauth: true,
  },
  sourcecraft: {
    name: "SourceCraft",
    logo: "sourcecraft",
    api: "/api/sourcecraft",
    tokenUrl: "https://sourcecraft.dev/portal/docs/en/sourcecraft/security/pat",
    oauth: false,
  },
};

const notices: Record<string, MessageKey> = {
  connected: "connect.repo.notice.connected",
  denied: "connect.repo.notice.denied",
  not_configured: "connect.repo.notice.notConfigured",
  state_expired: "connect.repo.notice.stateExpired",
  token_error: "connect.repo.notice.tokenError",
  error: "connect.repo.notice.error",
};


export function RepoConnect({ provider, surface = "home", onImported = openImportedProject }: {
  provider: RepoProviderId;
  surface?: ConnectorSurface;
  onImported?: (projectId: string, conversationId: string) => void;
}) {
  const { t } = useI18n();
  const config = PROVIDERS[provider];
  const [status, setStatus] = useState<ConnectorStatus>("loading");
  const [login, setLogin] = useState<string | null>(null);
  const [configured, setConfigured] = useState(true);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [repoQuery, setRepoQuery] = useState("");
  const [selected, setSelected] = useState<Repository | null>(null);
  const [reposOpen, setReposOpen] = useState(false);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [tokenOpen, setTokenOpen] = useState(surface === "workspace");
  const [savingToken, setSavingToken] = useState(false);
  const watchRef = useRef<number | null>(null);
  const filteredRepositories = useMemo(() => {
    const query = repoQuery.trim().toLocaleLowerCase();
    if (!query) return repositories;
    return repositories.filter(repository => repository.fullName.toLocaleLowerCase().includes(query));
  }, [repositories, repoQuery]);

  const stopWatching = useCallback(() => {
    if (watchRef.current !== null) { window.clearInterval(watchRef.current); watchRef.current = null; }
    setBusy(false);
  }, []);

  const loadStatus = useCallback(async (quiet = false): Promise<ConnectorStatus> => {
    try {
      const response = await fetch(config.api + "/status?origin=" + encodeURIComponent(window.location.origin));
      const data = await response.json() as Status;
      if (!response.ok) {
        // 404 — сервер ещё не знает этот маршрут (старая выкатка). Голое «Not Found» в карточке
        // ничего не объясняло, поэтому показываем причину, а не текст ответа Fastify.
        throw new Error(response.status === 404
          ? t("connect.repo.error.unsupported")
          : data.error ?? t("connect.repo.error.status", { provider: config.name, status: response.status }));
      }
      if (data.error) throw new Error(data.error);
      const next: ConnectorStatus = data.connected ? "connected" : data.configured === false ? "unavailable" : "disconnected";
      setStatus(next);
      setLogin(data.login ?? null);
      setConfigured(data.configured !== false);
      return next;
    } catch (e) {
      // Ошибка запроса не должна оставлять карточку в «Проверяем подключение…» навсегда:
      // возвращаем её в обычное состояние с понятным сообщением.
      setStatus("disconnected");
      if (!quiet) setError(e instanceof Error ? e.message : t("connect.error.status", { provider: config.name }));
      return "disconnected";
    }
  }, [config.api, config.name, t]);

  const loadRepositories = useCallback(async () => {
    setLoadingRepos(true); setError(null);
    try {
      const data = await fetch(config.api + "/repositories").then(response => response.json()) as { repositories?: Repository[]; error?: string };
      if (data.error) throw new Error(data.error);
      setRepositories(data.repositories ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("connect.error.repositories"));
    } finally { setLoadingRepos(false); }
  }, [config.api, t]);

  useEffect(() => {
    void loadStatus();
    return stopWatching;
  }, [loadStatus, stopWatching]);

  useEffect(() => {
    if (!reposOpen || status !== "connected") return;
    void loadRepositories();
  }, [reposOpen, status, loadRepositories]);

  function connect() {
    setError(null); setNotice(null);
    if (!config.oauth || !configured) {
      setNotice(config.oauth ? "not_configured" : null);
      setTokenOpen(true);
      return;
    }
    const url = config.api + "/connect?origin=" + encodeURIComponent(window.location.origin);
    const popup = window.open(url, "webnestdev-" + provider, "width=620,height=760,left=140,top=90");
    if (!popup || popup.closed) { window.location.href = url; return; }
    stopWatching();
    setBusy(true);
    watchRef.current = window.setInterval(() => {
      if (popup.closed) { stopWatching(); void loadStatus(true); return; }
      void loadStatus(true).then(next => {
        if (next !== "connected") return;
        stopWatching();
        setNotice("connected");
        try { popup.close(); } catch {}
      });
    }, 1500);
  }

  async function disconnect() {
    stopWatching();
    setBusy(true); setError(null);
    try {
      const response = await fetch(config.api + "/disconnect", { method: "POST" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? t("connect.error.confirmDisconnect", { provider: config.name }));
      }
      setLogin(null); setRepositories([]); setSelected(null); setReposOpen(false); setNotice(null);
      await loadStatus(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("connect.error.disconnect", { provider: config.name }));
    } finally { setBusy(false); }
  }

  async function saveToken() {
    const value = token.trim();
    if (!value) return;
    setSavingToken(true); setError(null); setNotice(null);
    try {
      const response = await fetch(config.api + "/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: value }),
      });
      const data = await response.json() as Status;
      if (!response.ok) throw new Error(data.error ?? t("connect.error.tokenRejected", { provider: config.name }));
      setToken(""); setTokenOpen(false); setNotice("connected");
      await loadStatus(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("connect.error.saveToken"));
    } finally { setSavingToken(false); }
  }

  async function importRepository() {
    if (!selected) return;
    setImporting(true); setError(null);
    try {
      const response = await fetch(config.api + "/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selected.id }),
      });
      const data = await response.json() as { error?: string; project?: { id: string }; conversation?: { id: string } };
      if (!response.ok || !data.project || !data.conversation) throw new Error(data.error ?? t("connect.error.import"));
      // Окно планировщика и первый запрос ставятся до открытия проекта: агент успевает
      // проанализировать репозиторий и задать вопрос, а не открыть пустой чат.
      queuePlannerStart(data.conversation.id, {
        prompt: importedRepositoryKickoff({ provider: config.name, fullName: selected.fullName, defaultBranch: selected.defaultBranch }),
        title: t("connect.import.title", { name: selected.fullName }),
      });
      onImported(data.project.id, data.conversation.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("connect.error.importGeneric"));
    } finally { setImporting(false); }
  }

  return <ConnectorCard
    name={config.name}
    logo={config.logo}
    status={status}
    account={login}
    busy={busy}
    busyLabel={t("connect.busy", { provider: config.name })}
    onConnect={connect}
    onDisconnect={() => void disconnect()}
    onRefresh={() => void loadStatus()}
    note={<>
      {notice && <div className={"connector-notice" + (notice === "connected" ? " ok" : "")}>{t(notices[notice] ?? notices.error, { provider: config.name })}</div>}
      {error && <div className="connector-notice">{error}</div>}
    </>}
  >
    <div className="connector-body">
      {status !== "connected" && <>
        <div className="connector-actions-row">
          <button className="ghost-button connector-toggle" onClick={() => setTokenOpen(open => !open)}>{tokenOpen ? t("connect.token.hide") : t("connect.token.show")}</button>
          <a className="ghost-button" href={config.tokenUrl} target="_blank" rel="noreferrer">{t("connect.token.where")} <ExternalLink size={11}/></a>
        </div>
        {tokenOpen && <div className="connector-key">
          <label>
            <span><KeyRound size={12}/> {t("connect.token.label", { provider: config.name })}</span>
            <input type="password" autoComplete="new-password" value={token} onChange={event => setToken(event.target.value)} placeholder={t("connect.token.fromProfile")}/>
          </label>
          <div className="connector-actions-row">
            <button className="connector-action connector-connect" onClick={() => void saveToken()} disabled={!token.trim() || savingToken}>{savingToken ? t("connect.token.checking") : t("connect.token.save")}</button>
          </div>
          <p className="connector-fineprint">{t("connect.token.checked")}</p>
        </div>}
      </>}

      {status === "connected" && <>
        <button className="ghost-button connector-toggle" onClick={() => setReposOpen(open => !open)}>{reposOpen ? t("connect.repos.hide") : t("connect.repos.import")}</button>
        {reposOpen && <>
          <div className="github-repository-search">
            <input value={repoQuery} onChange={event => setRepoQuery(event.target.value)} placeholder={t("connect.repos.search")} aria-label={t("connect.repos.searchAria", { provider: config.name })} autoFocus/>
            {repoQuery && <button className="ghost-button" onClick={() => setRepoQuery("")}>{t("connect.repos.reset")}</button>}
          </div>
          <div className="github-repositories">
            {filteredRepositories.length
              ? filteredRepositories.map(repository => <button key={repository.id} className={"github-repository" + (selected?.id === repository.id ? " selected" : "")} onClick={() => setSelected(repository)}>
                  <span><strong>{repository.fullName}</strong><small>{repository.isPrivate ? t("connect.repos.private") : t("connect.repos.public")} · {repository.defaultBranch}</small></span>
                </button>)
              : <span className="github-login">{loadingRepos ? t("connect.repos.loading") : repositories.length ? t("connect.repos.noMatch") : t("connect.repos.none")}</span>}
          </div>
          <div className="connector-repo-actions">
            <button className="ghost-button" onClick={() => void loadRepositories()} disabled={loadingRepos}>{t("connect.repos.refresh")}</button>
            <button className="connector-action connector-connect" onClick={() => void importRepository()} disabled={!selected || importing}><UploadCloud size={13}/> {importing ? t("connect.repos.importing") : t("connect.repos.importAction")}</button>
          </div>
          {importing&&<p className="connector-fineprint">{t("connect.repos.importingNote", { name: selected?.fullName ?? "" })}</p>}
          <p className="connector-fineprint">{t("connect.repo.freeNote")}</p>
        </>}
      </>}
    </div>
  </ConnectorCard>;
}
