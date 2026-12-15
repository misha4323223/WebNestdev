import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, ArrowRight, Check, ChevronLeft, Cloud, CreditCard, Database,
  Globe2, HardDrive, Lock, Mail, MessageSquare, Rocket, Server, ShieldCheck, Sparkles, X,
} from "lucide-react";
import { NestLoader } from "../../components/NestLoader";
import type { MessageKey } from "../../lib/i18n/messages";
import { useI18n } from "../../lib/i18n/use-i18n";
import { BrandMark, type BrandId } from "../../components/BrandLogo";
import {
  getDeploymentOptions,
  type DeploymentArchitecture,
  type DeploymentOptions,
  type DeploymentService,
} from "../../lib/deployment-api";
import { deploymentBrief, deploymentResumePrompt, type DeploymentChoice, type DeploymentHostingShape } from "../../lib/deployment-brief";

/**
 * Квиз развёртывания — единственный экран, где пользователь принимает решения, а не пишет
 * техническое задание. Тип проекта уже определён сервером, поэтому первый шаг — короткая сводка,
 * а не вопрос: выбор остаётся только там, где он действительно нужен (где размещать, какой домен,
 * какие сервисы), и спрятан за кнопкой «Выбрать», если автоопределение ошиблось.
 *
 * Отдельно различаются две вещи: чем отдаётся фронтенд и что выполняет бэкенд. Статический сайт
 * с оплатой, базой и рассылкой может работать как хранилище + функции — тогда шаг базы и сервисов
 * остаётся, хотя «серверного процесса» у проекта нет.
 *
 * После «Развернуть» окно закрывается, а агент получает собранный бриф и ведёт развёртывание
 * по deploy_project.md; недостающие ключи он запросит безопасными полями.
 */

type StepId = "target" | "project" | "hosting" | "domain" | "database" | "services" | "review";
type KnownArchitecture = Exclude<DeploymentArchitecture, "unknown">;

const STEP_KEYS: Record<StepId, MessageKey> = {
  target: "deploy.step.target",
  project: "deploy.step.project",
  hosting: "deploy.step.hosting",
  domain: "deploy.step.domain",
  database: "deploy.step.database",
  services: "deploy.step.services",
  review: "deploy.step.review",
};

const ARCH_KEYS: Record<DeploymentArchitecture, MessageKey> = {
  static: "deploy.arch.static",
  "static-functions": "deploy.arch.staticFunctions",
  functions: "deploy.arch.functions",
  server: "deploy.arch.server",
  unknown: "deploy.arch.unknown",
};

const ARCH_SUMMARY_KEYS: Record<DeploymentArchitecture, MessageKey> = {
  static: "deploy.summary.static",
  "static-functions": "deploy.summary.staticFunctions",
  functions: "deploy.summary.functions",
  server: "deploy.summary.server",
  unknown: "deploy.summary.static",
};

const SHAPE_KEYS: Record<DeploymentHostingShape, MessageKey> = {
  object: "deploy.shape.object.name",
  functions: "deploy.shape.functions.name",
  "object-functions": "deploy.shape.objectFunctions.name",
  container: "deploy.shape.container.name",
  vm: "deploy.shape.vm.name",
};

const TYPE_CHOICES: KnownArchitecture[] = ["static", "static-functions", "server"];

const TYPE_NAME_KEYS: Record<KnownArchitecture, MessageKey> = {
  static: "deploy.type.static.name",
  "static-functions": "deploy.type.staticFunctions.name",
  functions: "deploy.type.functions.name",
  server: "deploy.type.server.name",
};

const TYPE_NOTE_KEYS: Record<KnownArchitecture, MessageKey> = {
  static: "deploy.type.static.note",
  "static-functions": "deploy.type.staticFunctions.note",
  functions: "deploy.type.functions.note",
  server: "deploy.type.server.note",
};

const CLOUD_BRANDS: Record<string, BrandId> = {
  yandex: "yandex-cloud",
  timeweb: "timeweb",
  cloudru: "cloudru",
  mws: "mts",
  regru: "regru",
};

const CATEGORY_KEYS: Record<DeploymentService["category"], MessageKey> = {
  storage: "deploy.category.storage",
  email: "deploy.category.email",
  payments: "deploy.category.payments",
  ai: "deploy.category.ai",
  maps: "deploy.category.maps",
  crm: "deploy.category.crm",
};

const NEED_KEYS: Record<keyof DeploymentOptions["needs"], MessageKey> = {
  database: "deploy.need.database",
  storage: "deploy.need.storage",
  email: "deploy.need.email",
  sms: "deploy.need.sms",
  payments: "deploy.need.payments",
  ai: "deploy.need.ai",
  maps: "deploy.need.maps",
  crm: "deploy.need.crm",
};

function typeIcon(id: KnownArchitecture) {
  if (id === "static") return <Globe2 size={17}/>;
  if (id === "static-functions") return <Cloud size={17}/>;
  if (id === "functions") return <Sparkles size={17}/>;
  return <Server size={17}/>;
}

function defaultShape(architecture: DeploymentArchitecture): DeploymentHostingShape {
  if (architecture === "static") return "object";
  if (architecture === "static-functions") return "object-functions";
  if (architecture === "functions") return "functions";
  if (architecture === "server") return "container";
  return "object";
}

function shapeOptions(architecture: DeploymentArchitecture): Array<{ id: DeploymentHostingShape; name: MessageKey; note: MessageKey }> {
  if (architecture === "static") {
    return [
      { id: "object", name: "deploy.shape.object.name", note: "deploy.shape.object.note" },
      { id: "functions", name: "deploy.shape.functions.name", note: "deploy.shape.functions.note" },
    ];
  }
  if (architecture === "static-functions") {
    return [
      { id: "object-functions", name: "deploy.shape.objectFunctions.name", note: "deploy.shape.objectFunctions.note" },
      { id: "functions", name: "deploy.shape.functionsOnly.name", note: "deploy.shape.functionsOnly.note" },
    ];
  }
  if (architecture === "functions") {
    return [
      { id: "functions", name: "deploy.shape.functionsApi.name", note: "deploy.shape.functionsApi.note" },
    ];
  }
  return [
    { id: "container", name: "deploy.shape.container.name", note: "deploy.shape.container.note" },
    { id: "vm", name: "deploy.shape.vm.name", note: "deploy.shape.vm.note" },
  ];
}

function needLabel(key: keyof DeploymentOptions["needs"]) {
  return NEED_KEYS[key];
}

function domainError(value: string): MessageKey | "" {
  const text = value.trim();
  if (!text) return "deploy.error.domainEmpty";
  if (/\s/.test(text)) return "deploy.error.domainSpaces";
  if (text.length > 253) return "deploy.error.domainLong";
  const labels = text.split(".");
  if (labels.some(label => !label || label.length > 63 || label.startsWith("-") || label.endsWith("-"))) {
    return "deploy.error.domainLabels";
  }
  if (!/^[a-zа-яё0-9][a-zа-яё0-9.-]*\.[a-zа-яё]{2,}$/i.test(text)) return "deploy.error.domainFormat";
  return "";
}

export function DeploymentWizard({ projectId, onClose, onStarted, onOpenHosting }: {
  projectId: string;
  onClose: () => void;
  onStarted: (brief: string) => void;
  onOpenHosting?: () => void;
}) {
  const { t } = useI18n();
  const [options, setOptions] = useState<DeploymentOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [formError, setFormError] = useState("");
  const [architecture, setArchitecture] = useState<DeploymentArchitecture>("unknown");
  const [manualType, setManualType] = useState(false);
  const [showTypeChoice, setShowTypeChoice] = useState(false);
  const [shape, setShape] = useState<DeploymentHostingShape>("object");
  const [providerId, setProviderId] = useState("");
  const [domainMode, setDomainMode] = useState<"own" | "new" | "none">("none");
  const [domain, setDomain] = useState("");
  const [databaseMode, setDatabaseMode] = useState<"connected" | "create" | "none">("none");
  const [databaseOptionId, setDatabaseOptionId] = useState("yandex-postgresql");
  const [serviceIds, setServiceIds] = useState<string[]>([]);
  const [wantsSms, setWantsSms] = useState(false);
  const [ignorePlan, setIgnorePlan] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  // Развилка появляется до сводки: пользователь сначала выбирает, где живёт проект.
  // Для статики публикация уже доступна — карточка ведёт во вкладку «Публикация»;
  // серверным приложениям пока остаётся статус «Скоро».
  const [target, setTarget] = useState<"external" | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is a manual retry trigger; projectId is read by the loader
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError("");
    void getDeploymentOptions(projectId)
      .then(data => {
        if (!alive) return;
        setOptions(data);
        const detected = data.projectType.id;
        setArchitecture(detected);
        setManualType(false);
        setShowTypeChoice(detected === "unknown");
        setShape(defaultShape(detected));
        setProviderId((data.clouds.find(cloud => cloud.connected) ?? data.clouds[0])?.id ?? "");
        // Без признаков базы в проекте не предлагаем создать её по умолчанию: кнопка «Далее»
        // не должна означать согласие на платный кластер, которого никто не просил.
        setDatabaseMode(detected === "static" || detected === "unknown"
          ? "none"
          : data.needs.database ? (data.database.connected ? "connected" : "create") : data.database.connected ? "connected" : "none");
        setDatabaseOptionId(data.describeDatabase[0]?.id ?? "yandex-postgresql");
        // В категории (файлы, почта, оплата…) нужен один провайдер, а не все сразу.
        // Приоритет: провайдер, который уже есть в проекте (Postbox, Robokassa), затем
        // подключённый, затем первый в каталоге. Остальные остаются выбором.
        const bestByCategory = new Map<string, DeploymentService>();
        const score = (service: DeploymentService) => (service.preferred ? 4 : 0) + (service.connected ? 2 : 0);
        for (const service of data.services) {
          const current = bestByCategory.get(service.category);
          if (!current || score(service) > score(current)) bestByCategory.set(service.category, service);
        }
        setServiceIds([...bestByCategory.values()].map(service => service.id));
        setWantsSms(data.needs.sms && !data.smsSupported);
      })
      .catch(error => { if (alive) setLoadError(error instanceof Error ? error.message : t("deploy.loadFailed")); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [projectId, reload]);

  const databaseStep = Boolean(architecture === "server" || (options?.needs.database && architecture !== "static" && architecture !== "unknown"));

  const steps = useMemo<StepId[]>(() => {
    // Пока не выбраны внешние облака, дальше развилки не пускаем: публикация проекта
    // ещё не подключён и остаётся только статусом в первой карточке.
    if (target !== "external" || !options) return ["target"];
    if (architecture === "unknown") return ["target", "project"];
    const list: StepId[] = ["target", "project", "hosting", "domain"];
    if (databaseStep) list.push("database");
    if (options.services.length || (options.needs.sms && !options.smsSupported)) list.push("services");
    list.push("review");
    return list;
  }, [architecture, databaseStep, options, target]);

  useEffect(() => { setStepIndex(index => Math.min(index, steps.length - 1)); }, [steps.length]);

  // Escape закрывает квиз так же, как крестик: окно не должно ловить пользователя.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const step = steps[stepIndex] ?? "project";
  const selectedCloud = options?.clouds.find(cloud => cloud.id === providerId) ?? null;
  const selectedServices = options?.services.filter(service => serviceIds.includes(service.id)) ?? [];
  const selectedDatabase = options?.describeDatabase.find(option => option.id === databaseOptionId) ?? null;
  const planResume = Boolean(options?.plan.exists && options.plan.total > 0 && !options.plan.complete && !ignorePlan);
  const architectureTitle = t(ARCH_KEYS[architecture]);
  const visibleNeeds = options
    ? (Object.keys(options.needs) as Array<keyof DeploymentOptions["needs"]>).filter(key => options.needs[key] && !(architecture === "static" && key === "database"))
    : [];
  const functionsShape = shape === "functions" || shape === "object-functions";

  function goTo(next: number) {
    setFormError("");
    setStepIndex(Math.max(0, Math.min(steps.length - 1, next)));
  }

  function defaultDatabaseMode(next: DeploymentArchitecture) {
    if (next === "static" || next === "unknown") return "none";
    if (options?.database.connected) return "connected";
    if (options?.needs.database) return "create";
    return "none";
  }

  function chooseArchitecture(next: KnownArchitecture) {
    setArchitecture(next);
    setManualType(next !== options?.projectType.id);
    setShowTypeChoice(false);
    setShape(defaultShape(next));
    setDatabaseMode(defaultDatabaseMode(next));
    // Смена типа меняет набор шагов: оставаться на «Проверке» старой архитектуры нельзя.
    // Возвращаемся к сводке, а не к развилке площадки — она уже пройдена.
    setStepIndex(1);
    setFormError("");
  }

  function resetArchitecture() {
    if (!options) return;
    const detected = options.projectType.id;
    setArchitecture(detected);
    setManualType(false);
    setShowTypeChoice(detected === "unknown");
    setShape(defaultShape(detected));
    setDatabaseMode(defaultDatabaseMode(detected));
    setStepIndex(1);
    setFormError("");
  }

  function next() {
    if (step === "target") {
      if (target !== "external") { setFormError(t("deploy.error.target")); return; }
      goTo(1);
      return;
    }
    if (architecture === "unknown") {
      setFormError(t("deploy.error.type"));
      return;
    }
    if (step === "domain" && domainMode !== "none") {
      const error = domainError(domain);
      if (error) { setFormError(t(error)); return; }
    }
    goTo(stepIndex + 1);
  }

  /** Один провайдер на категорию: выбор почты не должен тянуть за собой все пять каталогов. */
  function toggleService(service: DeploymentService) {
    setServiceIds(current => {
      if (current.includes(service.id)) return current.filter(item => item !== service.id);
      const sameCategory = options?.services.filter(item => item.category === service.category).map(item => item.id) ?? [];
      return [...current.filter(item => !sameCategory.includes(item)), service.id];
    });
  }

  function start() {
    if (!options || !selectedCloud || target !== "external") return;
    if (architecture === "unknown") { setFormError(t("deploy.error.type")); return; }
    if (domainMode !== "none") {
      const error = domainError(domain);
      if (error) { setFormError(t(error)); goTo(steps.indexOf("domain")); return; }
    }
    if (!confirmed) { setFormError(t("deploy.error.confirm")); return; }
    const currentDatabase = options.database.connected ? options.database : undefined;
    const choice: DeploymentChoice = {
      projectName: options.project.name,
      architecture,
      manualType,
      projectType: options.projectType,
      hosting: { shape, provider: selectedCloud },
      domain: { mode: domainMode, ...(domainMode === "none" ? {} : { value: domain.trim() }) },
      database: {
        mode: databaseMode,
        ...(databaseMode === "create" && selectedDatabase ? { option: selectedDatabase } : {}),
        ...(databaseMode === "connected" && currentDatabase ? { current: currentDatabase } : {}),
      },
      services: selectedServices,
      sms: wantsSms,
      plan: options.plan,
      freshStart: ignorePlan && options.plan.exists,
    };
    onStarted(deploymentBrief(choice));
  }

  return <div className="modal-backdrop tech-backdrop deploy-backdrop" role="presentation" onMouseDown={onClose}>
    <section className="modal tech-modal deploy-wizard" role="dialog" aria-modal="true" aria-labelledby="deploy-title" onMouseDown={event => event.stopPropagation()}>
      <header className="modal-head">
        <div className="tech-modal-title">
          <span className="tech-modal-icon" aria-hidden="true"><Rocket size={15}/></span>
          <div className="tech-modal-heading">
            <span className="eyebrow">{t("deploy.eyebrow")}</span>
            <h2 id="deploy-title">{t("deploy.title")}</h2>
          </div>
        </div>
        <button type="button" className="icon-button" onClick={onClose} title={t("deploy.close")} aria-label={t("deploy.closeQuiz")}><X size={16}/></button>
      </header>

      {!loading && options && steps.length > 1 && <div className="deploy-steps" aria-label={t("deploy.stepsLabel")}>
        {steps.map((item, index) => <button
          type="button"
          key={item}
          className={"deploy-step" + (index === stepIndex ? " active" : "") + (index < stepIndex ? " done" : "")}
          onClick={() => goTo(index)}
          aria-current={index === stepIndex ? "step" : undefined}
        >
          <span>{index < stepIndex ? <Check size={10}/> : index + 1}</span>
          {t(STEP_KEYS[item])}
        </button>)}
      </div>}

      <div className="modal-body deploy-body">
        {step === "target" && <>
          <div className="deploy-target-lead">
            <span className="eyebrow">{t("deploy.target.eyebrow")}</span>
            <p>{t("deploy.target.question")}</p>
          </div>

          <div className="deploy-targets" aria-label={t("deploy.target.label")}>
            {architecture === "static" && onOpenHosting
              ? <button
                  type="button"
                  className="deploy-target"
                  onClick={onOpenHosting}
                  aria-label={t("deploy.target.openHosting")}
                >
                  <span className="deploy-target-head">
                    <span className="deploy-target-icon"><Server size={18}/></span>
                    <span className="deploy-target-badge live">{t("deploy.target.available")}</span>
                  </span>
                  <span className="deploy-target-kicker">NESTDEV PUBLICATION</span>
                  <strong>{t("deploy.target.nestdev")}</strong>
                  <span className="deploy-target-copy">{t("deploy.target.nestdevCopy")}</span>
                  <span className="deploy-target-cta">{t("deploy.target.nestdevOpen")} <ArrowRight size={12}/></span>
                </button>
              : <div className="deploy-target is-soon" aria-label={t("deploy.target.nestdevSoonAria")}>
                  <span className="deploy-target-head">
                    <span className="deploy-target-icon"><Server size={18}/></span>
                    <span className="deploy-target-badge soon"><Sparkles size={9}/> {t("deploy.target.soon")}</span>
                  </span>
                  <span className="deploy-target-kicker">NESTDEV PUBLICATION</span>
                  <strong>{t("deploy.target.nestdev")}</strong>
                  <span className="deploy-target-copy">{t("deploy.target.nestdevSoonCopy")}</span>
                  <span className="deploy-target-soon-note"><span className="deploy-target-soon-dot" aria-hidden="true"/>{t("deploy.target.nestdevSoonNote")}</span>
                </div>}

            <button
              type="button"
              className={"deploy-target" + (target === "external" ? " selected" : "")}
              onClick={() => { setTarget("external"); setFormError(""); }}
              aria-pressed={target === "external"}
            >
              <span className="deploy-target-head">
                <span className="deploy-target-icon"><Cloud size={17}/></span>
                <span className="deploy-target-badge live">{t("deploy.target.available")}</span>
              </span>
              <span className="deploy-target-brands" role="list" aria-label={t("deploy.target.brandsLabel")}>
                <span className="deploy-brand" role="listitem" title="Yandex Cloud"><BrandMark brand="yandex-cloud" size={18}/></span>
                <span className="deploy-brand" role="listitem" title="Cloud.ru"><BrandMark brand="cloudru" size={18}/></span>
                <span className="deploy-brand" role="listitem" title="MWS (MTS)"><BrandMark brand="mts" size={18}/></span>
                <span className="deploy-brand" role="listitem" title="Timeweb Cloud"><BrandMark brand="timeweb" size={18}/></span>
                <span className="deploy-brand" role="listitem" title="REG.RU"><BrandMark brand="regru" size={18}/></span>
              </span>
              <strong>{t("deploy.target.clouds")}</strong>
              <span className="deploy-target-copy">{t("deploy.target.cloudsCopy")}</span>
              <span className="deploy-target-list">
                <span><Check size={11}/> {t("deploy.target.cloudsContainers")}</span>
                <span><Globe2 size={11}/> {t("deploy.target.cloudsDomain")}</span>
              </span>
              <span className="deploy-target-cta">{target === "external" ? t("deploy.target.selected") : t("deploy.target.choose")} <ArrowRight size={12}/></span>
            </button>
          </div>


          {loadError && <div className="deploy-empty"><AlertTriangle size={20}/><strong>{t("deploy.loadErrorTitle")}</strong><span>{loadError}</span><button className="ghost-button" onClick={() => setReload(value => value + 1)}>{t("deploy.retry")}</button></div>}
          {formError && <div className="connector-notice" role="alert">{formError}</div>}
        </>}

        {step !== "target" && loading && <div className="deploy-loading"><NestLoader size={32} label={t("deploy.loaderLabel")}/>
            <span>{t("deploy.loading")}</span></div>}
        {step !== "target" && loadError && <div className="deploy-empty"><AlertTriangle size={20}/><strong>{t("deploy.loadErrorTitle")}</strong><span>{loadError}</span><button className="ghost-button" onClick={() => setReload(value => value + 1)}>{t("deploy.retry")}</button></div>}

        {!loading && options && step === "project" && <>

          {planResume && <div className="deploy-plan-banner">
            <div>
              <span className="eyebrow">{t("deploy.plan.eyebrow")}</span>
              <strong>{t("deploy.plan.step", { current: options.plan.done + 1, total: options.plan.total })}</strong>
              <small>{options.plan.current ?? t("deploy.plan.fallback")}</small>
            </div>
            <div className="deploy-plan-actions">
              <button className="send-button" onClick={() => onStarted(deploymentResumePrompt())}><Rocket size={13}/> {t("deploy.plan.continue")}</button>
              <button className="ghost-button" onClick={() => setIgnorePlan(true)}>{t("deploy.plan.new")}</button>
            </div>
          </div>}

          {architecture === "unknown"
            ? <div className="deploy-warning">
                <AlertTriangle size={14}/>
                <span>{t("deploy.typeUndetected")}</span>
              </div>
            : <>
                <div className="deploy-detected">
                  <div className="deploy-detected-head">
                    <span className="deploy-detected-icon"><Check size={14}/></span>
                    <div className="deploy-detected-title">
                      <strong>{architectureTitle}</strong>
                      <small>{t(ARCH_SUMMARY_KEYS[architecture])}</small>
                    </div>
                    {!manualType && !showTypeChoice && <button
                      type="button"
                      className="ghost-button deploy-pick"
                      onClick={() => setShowTypeChoice(true)}
                      aria-label={t("deploy.pickType")}
                    >{t("deploy.choose")}</button>}
                  </div>

                  {manualType && !showTypeChoice && <div className="deploy-note">
                    <ShieldCheck size={13}/><span>
                      {t("deploy.manual.prefix")}{" "}
                      <button type="button" className="deploy-link" onClick={() => setShowTypeChoice(true)}>{t("deploy.manual.another")}</button>
                      {" · "}
                      <button type="button" className="deploy-link" onClick={resetArchitecture}>{t("deploy.manual.redetect")}</button>
                    </span>
                  </div>}
                </div>

                <div className="deploy-subhead">
                  <span className="eyebrow">{t("deploy.needs.eyebrow")}</span>
                  <span className="deploy-muted">{t("deploy.needs.later")}</span>
                </div>
                <div className="deploy-needs">
                  {visibleNeeds.map(key => <span className="deploy-need" key={key} title={options.needsEvidence[key]?.join(", ")}>
                    <Check size={11}/>{t(needLabel(key))}
                  </span>)}
                  {visibleNeeds.length === 0 && <span className="deploy-muted">{t("deploy.needs.none")}</span>}
                </div>
              </>}

          {showTypeChoice && <div className="deploy-override">
            <div className="deploy-subhead">
              <span className="eyebrow">{t("deploy.types.eyebrow")}</span>
              {/* У неопределённого проекта это единственный путь вперёд: скрыть выбор нельзя. */}
              {!manualType && architecture !== "unknown" && <button type="button" className="deploy-link" onClick={() => setShowTypeChoice(false)}>{t("deploy.hide")}</button>}
            </div>
            <div className="deploy-types">
              {TYPE_CHOICES.map(choice => <button
                type="button"
                key={choice}
                className={"deploy-type" + (architecture === choice ? " selected" : "")}
                onClick={() => chooseArchitecture(choice)}
              >
                <span className="deploy-type-icon">{typeIcon(choice)}</span>
                <span><strong>{t(TYPE_NAME_KEYS[choice])}</strong><small>{t(TYPE_NOTE_KEYS[choice])}</small></span>
                {architecture === choice && <Check size={14} className="deploy-check"/>}
              </button>)}
              {options.projectType.backend === "functions" && <button
                type="button"
                className={"deploy-type" + (architecture === "functions" ? " selected" : "")}
                onClick={() => chooseArchitecture("functions")}
              >
                <span className="deploy-type-icon">{typeIcon("functions")}</span>
                <span>
                  <strong>{t("deploy.type.functions.name")}</strong>
                  <small>{t("deploy.type.functions.note")}</small>
                </span>
                {architecture === "functions" && <Check size={14} className="deploy-check"/>}
              </button>}
            </div>
          </div>}

          {formError && <div className="connector-notice" role="alert">{formError}</div>}
        </>}

        {!loading && options && step === "hosting" && <>
          <div className="deploy-lead">
            <span className="eyebrow">{t("deploy.hosting.eyebrow")}</span>
            <p>{architecture === "server"
              ? t("deploy.hosting.server")
              : architecture === "functions" || architecture === "static-functions"
                ? t("deploy.hosting.split")
                : t("deploy.hosting.notNeeded")}</p>
          </div>
          <div className="deploy-shapes">
            {shapeOptions(architecture).map(item => <button key={item.id} className={"deploy-choice" + (shape === item.id ? " selected" : " ")} onClick={() => setShape(item.id)}>
              <span className="deploy-choice-mark">{shape === item.id ? <Check size={12}/> : null}</span>
              <span><strong>{t(item.name)}</strong><small>{t(item.note)}</small></span>
            </button>)}
          </div>

          {functionsShape && <div className="deploy-note">
            <Cloud size={13}/><span>{architecture === "static"
              ? t("deploy.functionsNote.static")
              : t("deploy.functionsNote.api")}</span>
          </div>}

          <div className="deploy-subhead">
            <span className="eyebrow">{t("deploy.cloud.eyebrow")}</span>
            <span className="deploy-muted">{t("deploy.needs.later")}</span>
          </div>
          {options.clouds.length === 0 && <div className="deploy-note">
            <Lock size={13}/><span>{options.planNote ?? t("deploy.cloud.restricted")}</span>
          </div>}
          <div className="deploy-providers">
            {options.clouds.map(cloud => {
              const brand = CLOUD_BRANDS[cloud.id];
              return <button key={cloud.id} className={"deploy-provider" + (providerId === cloud.id ? " selected" : "")} onClick={() => setProviderId(cloud.id)}>
                <span className="deploy-provider-icon">
                  {brand ? <BrandMark brand={brand} size={18}/> : <Cloud size={15}/>}
                </span>
                <span className="deploy-provider-copy">
                  <strong>{cloud.name}</strong>
                  <small>{cloud.connected ? t("deploy.cloud.connected") + (cloud.account ? " · " + cloud.account : "") : t("deploy.cloud.notConnected")}</small>
                </span>
                {providerId === cloud.id && <Check size={13} className="deploy-check"/>}
              </button>;
            })}
          </div>
          {selectedCloud && !selectedCloud.connected && <div className="deploy-note">
            <ShieldCheck size={13}/><span>{t("deploy.cloud.keyNote", { name: selectedCloud.name })}</span>
          </div>}

          {formError && <div className="connector-notice" role="alert">{formError}</div>}
        </>}

        {!loading && options && step === "domain" && <>
          <div className="deploy-lead">
            <span className="eyebrow">{t("deploy.domain.eyebrow")}</span>
            <p>{t("deploy.domain.lead")}</p>
          </div>
          <div className="deploy-domain-modes">
            {([
              { id: "own" as const, icon: Globe2, name: t("deploy.domain.own"), note: t("deploy.domain.ownNote") },
              { id: "new" as const, icon: Sparkles, name: t("deploy.domain.new"), note: t("deploy.domain.newNote") },
              { id: "none" as const, icon: Server, name: t("deploy.domain.none"), note: t("deploy.domain.noneNote") },
            ]).map(item => {
              const Icon = item.icon;
              return <button key={item.id} className={"deploy-choice" + (domainMode === item.id ? " selected" : "")} onClick={() => { setDomainMode(item.id); setFormError(""); }}>
                <span className="deploy-choice-mark">{domainMode === item.id ? <Check size={12}/> : null}</span>
                <span><strong>{item.name}</strong><small>{item.note}</small></span>
                <Icon size={15} className="deploy-choice-icon"/>
              </button>;
            })}
          </div>
          {domainMode !== "none" && <label className="deploy-field">
            <span>{domainMode === "own" ? t("deploy.domain.yourLabel") : t("deploy.domain.wantedLabel")}</span>
            <input
              value={domain}
              onChange={event => { setDomain(event.target.value); setFormError(""); }}
              placeholder="example.ru"
              autoFocus
              spellCheck={false}
              aria-label={domainMode === "own" ? t("deploy.domain.yourLabel") : t("deploy.domain.wantedAria")}
            />
          </label>}
          <div className="deploy-note">
            <Globe2 size={13}/><span>
              {options.domains.some(item => item.connected)
                ? t("deploy.domain.registrarConnected", { list: options.domains.filter(item => item.connected).map(item => item.name).join(", ") })
                : options.restricted?.domains
                  ? t("deploy.domain.registrarRestricted")
                  : t("deploy.domain.registrarNone")}
            </span>
          </div>
          {formError && <div className="connector-notice" role="alert">{formError}</div>}
        </>}

        {!loading && options && step === "database" && <>
          <div className="deploy-lead">
            <span className="eyebrow">{t("deploy.db.eyebrow")}</span>
            <p>{architecture === "server" ? t("deploy.db.leadServer") : t("deploy.db.leadApi")}</p>
          </div>
          {options.database.connected && <button className={"deploy-choice" + (databaseMode === "connected" ? " selected" : "")} onClick={() => setDatabaseMode("connected")}>
            <span className="deploy-choice-mark">{databaseMode === "connected" ? <Check size={12}/> : null}</span>
            <span><strong>{t("deploy.db.connected")}</strong><small>{options.database.engine} · {options.database.host} · {options.database.database}</small></span>
            <Database size={15} className="deploy-choice-icon"/>
          </button>}

          <button className={"deploy-choice" + (databaseMode === "create" ? " selected" : "")} onClick={() => setDatabaseMode("create")}>
            <span className="deploy-choice-mark">{databaseMode === "create" ? <Check size={12}/> : null}</span>
            <span><strong>{t("deploy.db.create")}</strong><small>{t("deploy.db.createNote")}</small></span>
            <Sparkles size={15} className="deploy-choice-icon"/>
          </button>

          {databaseMode === "create" && <div className="deploy-db-options">
            {options.describeDatabase.map(option => <button key={option.id} className={"deploy-db-option" + (databaseOptionId === option.id ? " selected" : "")} onClick={() => setDatabaseOptionId(option.id)}>
              <span>{option.name}</span>
              <small>{option.note}</small>
            </button>)}
          </div>}

          <button className={"deploy-choice" + (databaseMode === "none" ? " selected" : "")} onClick={() => setDatabaseMode("none")}>
            <span className="deploy-choice-mark">{databaseMode === "none" ? <Check size={12}/> : null}</span>
            <span><strong>{t("deploy.db.none")}</strong><small>{t("deploy.db.noneNote")}</small></span>
          </button>

          <div className="deploy-note"><ShieldCheck size={13}/><span>{t("deploy.db.passwordNoteBefore")} <code>DATABASE_URL</code>{architecture === "server" ? t("deploy.db.passwordNoteServer") : t("deploy.db.passwordNoteFunction")}</span></div>
          {formError && <div className="connector-notice" role="alert">{formError}</div>}
        </>}

        {!loading && options && step === "services" && <>
          <div className="deploy-lead">
            <span className="eyebrow">{t("deploy.services.eyebrow")}</span>
            <p>{t("deploy.services.lead")}</p>
          </div>
          <div className="deploy-muted">{t("deploy.services.onePerCategory")}</div>
          <div className="deploy-services">
            {options.services.map(service => {
              const selected = serviceIds.includes(service.id);
              const Icon = service.category === "email" ? Mail : service.category === "payments" ? CreditCard : service.category === "storage" ? HardDrive : service.category === "ai" ? Sparkles : service.category === "maps" ? Globe2 : MessageSquare;
              return <button key={service.id} className={"deploy-service" + (selected ? " selected" : "")} onClick={() => toggleService(service)} role="checkbox" aria-checked={selected}>
                <span className="deploy-service-icon"><Icon size={15}/></span>
                <span className="deploy-service-copy">
                  <strong>{service.name}<em>{t(CATEGORY_KEYS[service.category])}</em></strong>
                  <small>{service.tagline}</small>
                  <code>{service.env.join(" · ")}</code>
                </span>
                <span className={"deploy-service-state" + (service.connected ? " connected" : "")}>{service.connected ? t("deploy.services.connected") : service.preferred ? t("deploy.services.inProject") : selected ? t("deploy.services.needKey") : ""}</span>
              </button>;
            })}
          </div>
          {options.needs.sms && !options.smsSupported && <button className={"deploy-sms" + (wantsSms ? " selected" : "")} onClick={() => setWantsSms(value => !value)} role="checkbox" aria-checked={wantsSms}>
            <span className="deploy-choice-mark">{wantsSms ? <Check size={12}/> : null}</span>
            <span><strong>{t("deploy.services.sms")}</strong><small>{t("deploy.services.smsNote")}</small></span>
          </button>}
          {!options.services.length && !(options.needs.sms && !options.smsSupported) && <div className="deploy-muted">{t("deploy.services.none")}</div>}
          {formError && <div className="connector-notice" role="alert">{formError}</div>}
        </>}

        {!loading && options && step === "review" && <>
          <div className="deploy-lead">
            <span className="eyebrow">{t("deploy.review.eyebrow")}</span>
            <p>{t("deploy.review.lead")}</p>
          </div>
          <div className="deploy-summary">
            <div><span>{t("deploy.review.architecture")}</span><strong>{architectureTitle}{manualType ? t("deploy.review.manual") : ""}</strong></div>
            <div><span>{t("deploy.review.hosting")}</span><strong>{t(SHAPE_KEYS[shape])} · {selectedCloud?.name ?? t("deploy.review.cloudMissing")}</strong></div>
            <div><span>{t("deploy.review.domain")}</span><strong>{domainMode === "none" ? t("deploy.review.noDomain") : domain.trim()}</strong></div>
            {databaseStep && <div><span>{t("deploy.review.database")}</span><strong>{databaseMode === "none" ? t("deploy.review.dbNone") : databaseMode === "connected" ? t("deploy.review.dbConnected") : t("deploy.review.dbCreate") + (selectedDatabase ? " · " + selectedDatabase.name : "")}</strong></div>}
            {functionsShape && selectedCloud && <div><span>{t("deploy.review.routes")}</span><strong>{domainMode === "none"
              ? t("deploy.review.noGateway")
              : selectedCloud.id === "yandex" ? t("deploy.review.gateway") : t("deploy.review.trigger")}</strong></div>}
            <div><span>{t("deploy.review.services")}</span><strong>{selectedServices.length ? selectedServices.map(service => service.name).join(", ") : t("deploy.review.servicesNone")}{wantsSms ? " · SMS" : ""}</strong></div>
          </div>

          {(selectedCloud && !selectedCloud.connected) || (domainMode !== "none" && !options.domains.some(item => item.connected)) || selectedServices.some(service => !service.connected)
            ? <div className="deploy-warning">
                <AlertTriangle size={14}/>
                <span>{t("deploy.review.notAllConnected")}</span>
              </div>
            : null}

          <label className={"deploy-consent" + (confirmed ? " checked" : "")}>
            <input type="checkbox" checked={confirmed} onChange={event => { setConfirmed(event.target.checked); setFormError(""); }}/>
            <span><strong>{t("deploy.consent.title")}</strong><small>{t("deploy.consent.note")}</small></span>
          </label>

          {formError && <div className="connector-notice" role="alert">{formError}</div>}
        </>}
      </div>

      <footer className="modal-foot deploy-foot">
        <div className="deploy-foot-left">
          {stepIndex > 0 && <button className="ghost-button" onClick={() => goTo(stepIndex - 1)}><ChevronLeft size={13}/> {t("deploy.back")}</button>}
          {options && <span className="deploy-progress-text">{t("deploy.progress", { step: t(STEP_KEYS[step]), current: stepIndex + 1, total: steps.length })}</span>}
        </div>
        <div className="deploy-foot-actions">
          <button className="ghost-button" onClick={onClose}>{t("deploy.cancel")}</button>
          {step === "target" && target !== "external"
            ? <button className="send-button deploy-next" disabled>{t("deploy.chooseTarget")}</button>
            : step !== "review"
              ? <button className="send-button deploy-next" onClick={next} disabled={!options || loading || (step !== "target" && architecture === "unknown") || (step === "hosting" && !selectedCloud)}>
                  {t("deploy.next")} <ArrowRight size={13}/>
                </button>
              : <button className="send-button deploy-start" onClick={start} disabled={!confirmed || !selectedCloud || architecture === "unknown" || target !== "external"}>
                  <Rocket size={13}/> {t("deploy.start")}
                </button>}
        </div>
      </footer>
    </section>
  </div>;
}
