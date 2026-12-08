import { Check, Copy, ExternalLink, Loader2, Monitor, MousePointerClick, Palette, RefreshCw, ScrollText, Smartphone, Square, Tablet, Terminal, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback,useEffect,useMemo,useRef,useState } from "react";
import { getPreviewLogs,getPreviewStatus,requestPreviewTicket,startPreview,stopPreview,touchPreview } from "../../lib/project-api";
import type { PreviewStartProgress, PreviewState } from "../../lib/types";
import { composeAgentDraft } from "../../lib/agent-compose";
import { elementPickPrompt, type PickedElement } from "../../lib/element-pick";
import { Hint } from "../../components/Hint";
import { NestLoader } from "../../components/NestLoader";
import { ThemePanel } from "./ThemePanel";
import { useElementPicker } from "./use-element-picker";
import { useRemoteElementPicker } from "./use-remote-picker";
import { useI18n } from "../../lib/i18n/use-i18n";
import type { MessageKey } from "../../lib/i18n/messages";

type Face="preview"|"logs";
/**
 * Устройство, под которое проверяется вёрстка. Кадр рисуется в настоящей ширине устройства
 * (телефон 390, планшет 834) и уменьшается масштабом — тогда медиазапросы приложения видят
 * ровно ту ширину, как на настоящем экране, а не ширину колонки предпросмотра.
 */
type Device="desktop"|"tablet"|"phone";
const DEVICES:Record<Device,{labelKey:MessageKey;width:number;height:number}> = {
  desktop:{labelKey:"preview.device.desktop",width:1280,height:800},
  tablet:{labelKey:"preview.device.tablet",width:834,height:1112},
  phone:{labelKey:"preview.device.phone",width:390,height:844},
};
const deviceKey="webnestdev.previewDevice";
/** Доля полосы для каждого этапа: текст не нужен, движение само показывает прогресс. */
const START_PERCENT:Record<PreviewStartProgress["phase"],number> = {
  checking:8,
  installing:34,
  building:66,
  starting:88,
  waiting:96,
};

/**
 * Адрес живого превью. Слэш в конце обязателен: без него относительные ссылки приложения
 * ("style.css", "app.js") разрешаются на уровень выше — в платформенный 404 с JSON, и браузер
 * отказывается применять стили и скрипты ("MIME type application/json"). Сервер так же
 * перенаправляет вход без слэша на этот адрес.
 */
function previewUrl(projectId:string){return "/api/projects/"+encodeURIComponent(projectId)+"/preview/open/";}

/**
 * Адрес для кадра и для кнопки «Открыть». Когда на сервере настроен публичный домен предпросмотра,
 * приложение открывается по своему адресу (`<проект>.preview.домен`): там оно стоит в корне, поэтому
 * его абсолютные ссылки и живая перезагрузка работают так же, как при обычном запуске, и ссылку
 * можно отдать другому человеку. Путь в панели остаётся запасным.
 */
function previewAddress(projectId:string,publicTicket:string){return publicTicket||previewUrl(projectId);}

/**
 * Кадр чужого origin: публичный адрес предпросмотра открывается на своём домене, и документ
 * приложения из панели не читается. Выбор элемента там недоступен — это проверяется до кнопки.
 */
function crossOriginAddress(address:string){
  try{return new URL(address,window.location.origin).origin!==window.location.origin}catch{return false}
}

export function PreviewPanel({projectId,reloadToken=0,open=false,onClose,onHide,onRunningChange}:{projectId:string;reloadToken?:number;open?:boolean;onClose?:()=>void;onHide?:()=>void;onRunningChange?:(running:boolean)=>void}){
  const { t } = useI18n();
  const [preview,setPreview]=useState<PreviewState>({running:false});
  const [face,setFace]=useState<Face>("preview");
  const [logs,setLogs]=useState("");
  const [error,setError]=useState("");
  // Клик по «Запустить» сразу включает индикатор: сам POST /preview/start ждёт установку
  // зависимостей и сборку, и до ответа в панели не было ни одного видимого изменения.
  const [starting,setStarting]=useState(false);
  const [logsError,setLogsError]=useState("");
  const [loadingLogs,setLoadingLogs]=useState(false);
  // Панель темы — слой поверх кадра: палитра открывается из строки устройств и закрывается
  // крестиком или Escape, не уводя из предпросмотра.
  const [themeOpen,setThemeOpen]=useState(false);
  // Выбор устройства переживает закрытие панели: обычно его ставят один раз под проверку вёрстки.
  const [device,setDevice]=useState<Device>(()=>{try{const stored=localStorage.getItem(deviceKey);return stored==="tablet"||stored==="phone"?stored:"desktop"}catch{return "desktop"}});
  const canvasRef=useRef<HTMLDivElement|null>(null);
  const [canvas,setCanvas]=useState({width:0,height:0});
  // Выбор элемента: режим включается кнопкой, клик по кадру описывает элемент, и только кнопка
  // «Изменить в чате» передаёт описание агенту. Сам клик в приложение не проходит (см. хук).
  const [picking,setPicking]=useState(false);
  const [picked,setPicked]=useState<PickedElement|null>(null);
  const [frameEl,setFrameEl]=useState<HTMLIFrameElement|null>(null);
  const frameRef=useCallback((node:HTMLIFrameElement|null)=>setFrameEl(node),[]);

  useEffect(()=>{try{localStorage.setItem(deviceKey,device)}catch{}},[device]);

  // Кадр в ширине устройства больше колонки предпросмотра, поэтому он уменьшается масштабом.
  // Размер холста меряется, а не берётся из окна: панель на телефоне занимает почти весь экран,
  // на десктопе это узкая колонка справа, и масштаб у них разный.
  // biome-ignore lint/correctness/useExhaustiveDependencies: face, running and device are triggers: the frame is remeasured when its layout changes
  useEffect(()=>{
    const element=canvasRef.current;
    if(!element)return;
    const observer=new ResizeObserver(entries=>{
      const box=entries[0]?.contentRect;
      if(box)setCanvas({width:box.width,height:box.height});
    });
    observer.observe(element);
    return ()=>observer.disconnect();
  },[face,preview.running,device]);

  const spec=DEVICES[device];
  // ResizeObserver отдаёт content-box, то есть холст без внутренних отступов, поэтому масштаб
  // считается прямо по нему. Кадр только уменьшается (не больше 1) и всегда целиком помещается
  // в холст: раньше он сохранял неумасштабированный размер в раскладке, вылезал за край и
  // обрезался — отсюда «телефон где-то внизу и сбоку».
  //
  // Масштаб кадра — CSS `zoom`, а не `transform: scale()`. Разница не косметическая: при
  // transform кадр становится отдельным композитным слоем, и в части браузеров (прежде всего
  // WebKit на телефоне) колесо и палец перестают прокручивать страницу внутри iframe: кнопки
  // нажимаются, а скролла нет. `zoom` масштабирует обычную раскладку — медиазапросы внутри
  // приложения по-прежнему видят настоящую ширину устройства (при zoom 0.5 `window.innerWidth`
  // внутри кадра остаётся 1280), а прокрутка работает как в обычном окне.
  const fit=canvas.width>0&&canvas.height>0?Math.min(1,canvas.width/spec.width,canvas.height/spec.height):0;

  // Ручной масштаб поверх «вписать»: 1 — кадр целиком в колонке, больше — можно приблизить и
  // пролистать холст (он скроллится), меньше — увидеть страницу целиком даже на телефоне.
  // Смена устройства сбрасывает масштаб: у 390 и 1280 px разный смысл одного и того же шага.
  const [zoom,setZoom]=useState(1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: device is a trigger: switching devices resets the zoom
  useEffect(()=>{setZoom(1)},[device]);
  const scale=fit>0?Math.min(4,Math.max(0.1,fit*zoom)):0;
  const zoomBy=(step:number)=>setZoom(value=>Math.min(4,Math.max(0.5,Math.round((value+step)*100)/100)));

  // Номер загрузки кадра: каждый свежий статус (открытие проекта, конец прогона агента, кнопка
  // «Обновить») грузит кадр заново. Раньше он загружался один раз и оставался тем, что прокси успел
  // отдать пустым во время старта: логи говорили «запущено», а в панели так и висела белая страница.
  const [frameToken,setFrameToken]=useState(0);
  // Ссылка с билетом на публичный адрес. Билет выпускается на этот проект и на время: по адресу
  // предпросмотра cookie сессии панели не отправляется (она выставляется для домена панели).
  const [publicLink,setPublicLink]=useState("");
  // Пока билет в пути, кадр не подставляется путём панели: в production этот путь закрыт, и
  // пользователь успевал увидеть 503 вместо своего приложения.
  const [publicLinkPending,setPublicLinkPending]=useState(false);
  // Адрес показывается рядом с кнопкой копирования: ссылку отдают другому человеку, поэтому
  // копировать её должно быть можно в один тап, а не выделять текст мышью.
  const [copied,setCopied]=useState(false);
  // Docker и hybrid не встраиваются в панель: их приложение живёт в отдельной вкладке. Только
  // static остаётся обычным кадром, поэтому device/theme/picker относятся к нему, а не к runtime.
  const runtimeMode=preview.mode==="container"||preview.mode==="hybrid";
  // Внутренние режимы (Docker/hybrid) — не часть клиентского интерфейса: человеку важно, что
  // это предпросмотр его проекта в отдельном окне, а не на какой машине он поднят.
  const runtimeLabel=t("preview.runtimeLabel");
  const externalAddress=publicLink||(import.meta.env.PROD?"":previewUrl(projectId));
  // Кадр на своём домене читается из панели напрямую, на публичном адресе — через мост выбора
  // элемента (postMessage): политика одного origin не даёт панели читать чужой документ.
  const crossOrigin=crossOriginAddress(previewAddress(projectId,publicLink));
  const previewOrigin=useMemo(()=>{try{return new URL(previewAddress(projectId,publicLink),window.location.origin).origin}catch{return ""}},[projectId,publicLink]);
  async function copyPublicLink(){
    const url=new URL(previewAddress(projectId,publicLink),window.location.origin).href;
    try{
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(()=>setCopied(false),1600);
    }catch{setError(t("preview.copyManual",{url}))}
  }  const refresh=useCallback(async()=>{
    setError("");
    try {
      const next=await getPreviewStatus(projectId);
      setPreview(next);
      // Приложение могло подняться уже после того, как кадр загрузился: со новым статусом он берётся заново.
      if(next.running&&!next.ownerUnavailable)setFrameToken(value=>value+1);
    }catch(e){setError(e instanceof Error?e.message:t("preview.statusFailed"))}
  },[projectId,t]);
  // Refreshed when the project changes and after every agent run: a preview the agent
  // started through preview.start shows up here without the user pressing anything.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken is a trigger: an agent run should re-read the same project's status
  useEffect(()=>{void refresh()},[refresh,reloadToken]);

  // Билет просится на каждый показ заново: он короткоживущий, а открытый кадр должен работать
  // даже тогда, когда вкладка простояла дольше его срока. Отказ — не ошибка панели: приложение
  // остаётся доступным по пути в панели, поэтому кадр просто берётся оттуда.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken and frameToken are triggers: a fresh frame needs a fresh ticket
  useEffect(()=>{
    if(!preview.running||!preview.publicUrl){setPublicLink("");setPublicLinkPending(false);return}
    let cancelled=false;
    setPublicLinkPending(true);
    requestPreviewTicket(projectId)
      .then(result=>{if(!cancelled)setPublicLink(result.url)})
      .catch(()=>{if(!cancelled)setPublicLink("")})
      .finally(()=>{if(!cancelled)setPublicLinkPending(false)});
    return ()=>{cancelled=true};
  },[projectId,preview.running,preview.publicUrl,reloadToken,frameToken]);

  // Пока приложение поднимается, статус перечитывается сам: иначе кадр загружался один раз в
  // момент старта, оставался белым, и человеку приходилось вручную нажимать «Обновить».
  // Ждём и подтверждения адреса (`settled`), а не только ответа приложения: на первом запуске
  // dev-сервер отвечает позже, чем контейнер начинает считать себя живым.
  const ownerUnavailable=Boolean(preview.running&&preview.ownerUnavailable);
  const previewReady=Boolean(preview.running&&!ownerUnavailable&&preview.ready===true&&(preview.settled===true||preview.viaExec===true));
  const startProgress=preview.starting;
  const startingNow=starting||Boolean(startProgress);
  const showStarting=startingNow&&!previewReady;
  // Пока идёт старт, статус перечитывается чаще обычного ожидания: на первом запуске сервер
  // проходит установку и сборку, и панель должна показывать актуальный этап, а не только спиннер.
  useEffect(()=>{
    if(!startingNow&&(!preview.running||previewReady))return;
    let cancelled=false;
    const timer=window.setInterval(()=>{
      void getPreviewStatus(projectId)
        .then(next=>{
          if(cancelled)return;
          setPreview(next);
          if(next.running&&!next.ownerUnavailable&&next.ready!==false&&(next.settled!==false||next.viaExec))setFrameToken(value=>value+1);
          if(next.running&&!next.ownerUnavailable&&next.ready===true&&(next.settled!==false||next.viaExec))setStarting(false);
        })
        .catch(()=>undefined);
    },1500);
    return ()=>{cancelled=true;window.clearInterval(timer)}
  },[projectId,preview.running,previewReady,startingNow]);

  const loadLogs=useCallback(async()=>{
    setLoadingLogs(true);setLogsError("");
    try{
      const result=await getPreviewLogs(projectId);
      setLogs(result.logs);
      // Логи читаются каждые четыре секунды, а статус — только при открытии проекта и после прогона
      // агента. Контейнер, который к этому моменту завершился или исчез, иначе оставлял панель
      // «запущенной»: кнопка «Остановить» вместо «Запустить», пустой кадр и ошибка запуска.
      if(!result.running)setPreview(result.starting?{running:false,starting:result.starting}:{running:false});
    }
    catch(e){setLogsError(e instanceof Error?e.message:t("preview.logsFailed"))}
    finally{setLoadingLogs(false)}
  },[projectId,t]);

  // Только static живёт, пока открыта панель. Docker/hybrid открываются в отдельной вкладке,
  // и панель не должна продлевать им жизнь: иначе трёхминутный простой никогда не наступит.
  useEffect(()=>{
    if(!preview.running||runtimeMode)return;
    const beat=()=>{
      if(document.visibilityState!=="visible")return;
      void touchPreview(projectId).catch(()=>undefined);
    };
    beat();
    const timer=window.setInterval(beat,60000);
    return ()=>window.clearInterval(timer);
  },[preview.running,runtimeMode,projectId]);

  // Вернулись из отдельной вкладки — перечитываем статус без touch. Если preview уже остановлен
  // по простою, панель уберёт ссылку и снова покажет запуск.
  useEffect(()=>{
    if(!runtimeMode)return;
    const onFocus=()=>void refresh();
    window.addEventListener("focus",onFocus);
    return ()=>window.removeEventListener("focus",onFocus);
  },[runtimeMode,refresh]);

  // Logs refresh while the back face is visible, so the dev server output stays current.
  useEffect(()=>{
    if(face!=="logs")return;
    void loadLogs();
    // During the long first start the log line is the progress itself: poll it as often as the
    // status, not every four seconds like ordinary dev-server output.
    const timer=setInterval(()=>void loadLogs(),startingNow?1500:4000);
    return ()=>clearInterval(timer);
  },[face,loadLogs,startingNow]);

  // On a phone the panel is a drawer, and every other overlay here closes on Escape.
  useEffect(()=>{
    if(!open)return;
    const onKey=(event:KeyboardEvent)=>{
      if(event.key!=="Escape")return;
      // Сначала закрывается тема: это слой внутри панели, и Escape не должен уводить из предпросмотра целиком.
      if(themeOpen){setThemeOpen(false);return}
      onClose?.();
    };
    window.addEventListener("keydown",onKey);
    return ()=>window.removeEventListener("keydown",onKey);
  },[open,onClose,themeOpen]);

  // Whether the preview is live is shown on the top-bar button that opens this drawer.
  useEffect(()=>{onRunningChange?.(Boolean(preview.running&&!preview.ownerUnavailable))},[preview.running,preview.ownerUnavailable,onRunningChange]);

  async function start(){
    if(starting||ownerUnavailable)return;
    setError("");
    setStarting(true);
    setLogs("");
    try{
      const next=await startPreview(projectId);
      setPreview(next);
      // Если сервер ответил «уже запускается», кадр не ждёт ручного обновления: эффект выше
      // сам дочитает статус до готовности и перезагрузит его один раз.
      if(next.running&&next.ready!==false)setFrameToken(value=>value+1);
      // Контейнер уже создан, но приложение ещё отвечает: оставляем индикатор до готовности.
      if(!next.running||next.ready!==false)setStarting(false);
    }
    catch(e){setStarting(false);setError(e instanceof Error?e.message:t("preview.startFailed"))}
  }
  async function stop(){
    setError("");
    setStarting(false);
    try{await stopPreview(projectId);setPreview({running:false})}
    catch(e){setError(e instanceof Error?e.message:t("preview.stopFailed"))}
  }

  // Описание элемента уходит в поле ввода агента, а не отправляется: что именно сделать —
  // «крупнее», «в акцентный цвет» — знает только человек.
  function changeInChat(){
    if(!picked)return;
    composeAgentDraft(elementPickPrompt(picked));
    setPicked(null);
    setPicking(false);
    // На телефоне панель — шторка поверх чата: без закрытия человек не увидит, куда попал текст.
    onClose?.();
  }

  useElementPicker({
    frame:frameEl,
    active:picking&&preview.running&&!ownerUnavailable&&!runtimeMode&&face==="preview"&&!crossOrigin,
    onPick:element=>{setPicking(false);setPicked(element)},
    onCancel:()=>setPicking(false),
  });
  // Публичный адрес: подсветку и клик делает мост внутри приложения, панель присылает команду.
  useRemoteElementPicker({
    frame:frameEl,
    active:picking&&preview.running&&!ownerUnavailable&&!runtimeMode&&face==="preview"&&crossOrigin,
    targetOrigin:previewOrigin,
    onPick:element=>{setPicking(false);setPicked(element)},
    onCancel:()=>setPicking(false),
  });
  // Кадр остановили, ушли в логи или открыли runtime-ссылку — выбранного элемента больше нет.
  useEffect(()=>{
    if(!preview.running||ownerUnavailable||face!=="preview"||runtimeMode){setPicking(false);setPicked(null)}
    if(runtimeMode||ownerUnavailable)setThemeOpen(false);
  },[preview.running,ownerUnavailable,face,runtimeMode]);

  return <>
  {/* Затемнение и панель — одна выезжающая поверх рабочей области пара: на широком экране
      и то, и другое скрыто, панель остаётся обычной колонкой справа. */}
  <div className={"preview-backdrop"+(open?" open":"")} onClick={onClose} aria-hidden="true"/>
  <aside id="preview-panel" className={"preview"+(open?" open":"")}>
    <div className="preview-grabber" aria-hidden="true"><span/></div>
    {/* Заголовок и действия стоят двумя строками: в узкой шторке подпись «Рабочая область»
        раньше сжималась в ноль и кнопки наезжали на неё. Первая строка — что открыто и крестик,
        вторая — вкладки и управление предпросмотром. */}
    <div className="preview-head">
      <div className="preview-title">
        <span className="eyebrow">{t("preview.eyebrow")}</span>
        <div className="preview-title-line">
          <strong>{face==="preview"?t("preview.titlePreview"):t("preview.titleLogs")}</strong>
          <Hint label={t("preview.hintLabel")}>{t("preview.hint")}</Hint>
        </div>
      </div>
      <button className="icon-button preview-close" onClick={onHide??onClose} title={t("preview.hide")} aria-label={t("preview.hide")}><X size={15}/></button>
      <div className="preview-actions">
        <div className="preview-flip" role="tablist" aria-label={t("preview.tabsAria")}>
          <button role="tab" aria-selected={face==="preview"} className={face==="preview"?"active":""} onClick={()=>setFace("preview")}><Monitor size={13}/> {t("preview.tabPreview")}</button>
          <button role="tab" aria-selected={face==="logs"} className={face==="logs"?"active":""} onClick={()=>setFace("logs")}><ScrollText size={13}/> {t("preview.tabLogs")}</button>
        </div>
        {face==="preview"
          ? <>
              {preview.running&&!ownerUnavailable&&!runtimeMode&&<button className={"icon-button preview-pick-btn"+(picking?" active":"")} onClick={()=>{setPicked(null);setPicking(value=>!value);setThemeOpen(false)}} aria-pressed={picking} title={crossOrigin?t("preview.pickTitleCross"):t("preview.pickTitle")} aria-label={t("preview.pickAria")}><MousePointerClick size={14}/></button>}
              {preview.running&&!ownerUnavailable?<button className="icon-button" onClick={()=>void stop()} title={t("preview.stop")}><Square size={14}/></button>:<button className="icon-button" onClick={()=>void start()} disabled={startingNow||ownerUnavailable} title={ownerUnavailable?t("preview.startOwner"):startingNow?t("preview.startingShort"):t("preview.start")}>{startingNow?<Loader2 className="preview-spin" size={14}/>:<Terminal size={14}/>}</button>}
              <button className="icon-button" onClick={()=>void refresh()} title={t("preview.refresh")}><RefreshCw size={14}/></button>
              {preview.running&&!ownerUnavailable&&externalAddress&&<a className="icon-button" href={externalAddress} target="_blank" rel="noreferrer" title={t("preview.openExternal")}><ExternalLink size={14}/></a>}
            </>
          : <button className="icon-button" onClick={()=>void loadLogs()} disabled={loadingLogs} title={t("preview.refreshLogs")}><RefreshCw size={14}/></button>}
      </div>
    </div>
    {error&&<div className="preview-error">{error}</div>}
    {/* Подсказка нужна и тому, кто ждёт запуска (ready===false), и тому, у кого страница белая при
        живом приложении (settled===false). Режим `docker exec` — рабочий: приложение видно, и
        отдельная строка об этом только отвлекает, поэтому подсказку для него не показываем. */}
    {!error&&!ownerUnavailable&&preview.running&&(preview.ready===false||(preview.settled===false&&!preview.viaExec))&&<div className="preview-hint">{preview.hint??t("preview.startingHint")}</div>}
    {/* Публичный адрес показывается, а не прячется в подсказке кнопки: это адрес, который видят
        другие, и по нему приложение работает без переписывания ссылок. */}
    {!error&&!ownerUnavailable&&preview.running&&preview.publicUrl&&externalAddress&&<div className="preview-share">
      <span className="preview-share-label">{t("preview.publicAddress")}</span>
      <Hint label={t("preview.publicHintLabel")}>{t("preview.publicHint")}</Hint>
      <a className="preview-share-link" href={externalAddress} target="_blank" rel="noreferrer">
        <ExternalLink size={11}/>
        <span>{preview.publicUrl.replace(/^https?:\/\//,"")}</span>
      </a>
      <button className="preview-share-copy" onClick={()=>void copyPublicLink()} title={copied?t("preview.copied"):t("preview.copyAddress")} aria-label={t("preview.copyAria")}>
        {copied?<Check size={12}/>:<Copy size={12}/>}
      </button>
    </div>}
    {/* Панель устройств: ширина кадра — настоящая ширина устройства, поэтому медиазапросы
        приложения срабатывают так же, как на телефоне и планшете, а не по ширине колонки. */}
    {face==="preview"&&!ownerUnavailable&&!runtimeMode&&<div className="preview-devices" role="group" aria-label={t("preview.devicesAria")}>
      <div className="preview-devices-group">
        {(["desktop","tablet","phone"] as Device[]).map(id=>{
          const Icon=id==="desktop"?Monitor:id==="tablet"?Tablet:Smartphone;
          return <button key={id} className={"preview-device-btn"+(device===id?" active":"")} onClick={()=>setDevice(id)} aria-pressed={device===id} title={t(DEVICES[id].labelKey)} aria-label={t(DEVICES[id].labelKey)}><Icon size={14}/></button>;
        })}
      </div>
      <div className="preview-devices-side">
        <span className="preview-devices-size">{t("preview.devicesSize",{label:t(spec.labelKey),width:spec.width})}</span>
        <div className="preview-zoom" role="group" aria-label={t("preview.zoomAria")}>
          <button className="preview-zoom-btn" onClick={()=>zoomBy(-0.25)} disabled={zoom<=0.5} title={t("preview.zoomOut")} aria-label={t("preview.zoomOut")}><ZoomOut size={12}/></button>
          <button className={"preview-zoom-value"+(Math.abs(zoom-1)<0.001?" fit":"")} onClick={()=>setZoom(1)} title={t("preview.zoomFit")}>{scale>0?Math.round(scale*100)+"%":"—"}</button>
          <button className="preview-zoom-btn" onClick={()=>zoomBy(0.25)} disabled={zoom>=4} title={t("preview.zoomIn")} aria-label={t("preview.zoomIn")}><ZoomIn size={12}/></button>
        </div>
        <button className={"preview-theme-btn"+(themeOpen?" active":"")} onClick={()=>setThemeOpen(value=>!value)} aria-pressed={themeOpen} title={t("preview.themeTitle")}>
          <Palette size={12}/> {t("theme.tabTheme")}
        </button>
      </div>
    </div>}
    {/* Режим выбора: подсказка сверху, а после выбора — карточка с тем, что именно попало в
        селектор. Задача уходит в чат только кнопкой «Изменить в чате». */}
    {picking&&<div className="preview-pick-hint" role="status"><MousePointerClick size={12}/> {t("preview.pickHint")}</div>}
    {picked&&<div className="preview-pick">
      <div className="preview-pick-meta">
        <span className="preview-pick-label">{picked.label}</span>
        <code className="preview-pick-selector">{picked.selector}</code>
      </div>
      <button className="preview-pick-send" onClick={changeInChat}>{t("preview.changeInChat")}</button>
      <button className="icon-button" onClick={()=>setPicked(null)} title={t("preview.resetPick")} aria-label={t("preview.resetPick")}><X size={13}/></button>
    </div>}
    <div className="preview-body">
      <div className={"preview-stage"+(face==="logs"?" flipped":"")}>
        <div className="preview-face preview-front">
          {showStarting
            ? <StartProgress progress={startProgress}/>
            : ownerUnavailable
            ? <div className="preview-empty"><div className="preview-icon"><Terminal size={20}/></div><strong>{t("preview.ownerUnavailableTitle")}</strong><span>{preview.hint??t("preview.ownerUnavailableText")}</span><button className="ghost-button" onClick={()=>void refresh()}>{t("preview.checkAgain")}</button></div>
            : preview.running
            ? import.meta.env.PROD && !preview.publicUrl
              // В production кадр с адреса панели отдал бы код проекта на том же origin, где лежит
              // сессия: он смог бы читать её API и DOM. Сервер такую дверь закрывает (503), а панель
              // говорит причину вместо пустого кадра.
              ? <div className="preview-empty"><div className="preview-icon"><Terminal size={20}/></div><strong>{t("preview.unavailableTitle")}</strong><span>{t("preview.unavailableText")}</span></div>
              : runtimeMode
              // Docker/hybrid не встраиваются: у панели нет кадра, только ссылка на отдельную
              // вкладку. Так панель не продлевает preview и он может уйти в простой.
              ? <div className="preview-empty preview-external">
                <div className="preview-icon"><ExternalLink size={20}/></div>
                <strong>{runtimeLabel}</strong>
                <span>{t("preview.opensInNewWindow")}</span>
                {externalAddress
                  ? <a className="ghost-button" href={externalAddress} target="_blank" rel="noreferrer">{t("preview.openNewWindow")}</a>
                  : <span>{t("preview.preparingLink")}</span>}
                <span className="preview-external-note">{t("preview.externalNote")}</span>
              </div>
              : publicLinkPending&&!publicLink
              ? <div className="preview-empty"><div className="preview-icon"><Terminal size={20}/></div><strong>{t("preview.preparingTitle")}</strong><span>{t("preview.preparingText")}</span></div>
              : <div className="preview-canvas" ref={canvasRef}>
                {/* Кадр рисуется в настоящей ширине устройства, поэтому медиазапросы приложения
                    срабатывают как на телефоне, планшете и десктопе; видимый размер даёт zoom,
                    которым кадр вписывается в колонку предпросмотра. */}
                {scale>0&&<div className={"preview-device "+device} style={{width:spec.width,height:spec.height,zoom:scale}}>
                  <iframe key={reloadToken+"-"+frameToken+publicLink+"-"+device} ref={frameRef} className="preview-frame" title={t("preview.frameTitle")} src={previewAddress(projectId,publicLink)}/>
                </div>}
              </div>
            : <div className="preview-empty"><div className="preview-icon"><Terminal size={20}/></div><strong>{t("preview.emptyTitle")}</strong><span>{t("preview.emptyText")}</span><button className="ghost-button" onClick={()=>void start()} disabled={startingNow}>{t("preview.startPreview")}</button></div>}
        </div>
        <div className="preview-face preview-back">
          <div className="preview-logs-head">
            <span className={preview.running||startingNow?"preview-logs-live":"preview-logs-idle"}>{ownerUnavailable?t("preview.logsState.owner"):preview.running?t("preview.logsState.running"):startingNow?t("preview.logsState.starting"):t("preview.logsState.stopped")}</span>
            <small>{loadingLogs?t("preview.logsUpdate.loading"):startingNow?t("preview.logsUpdate.fast"):t("preview.logsUpdate.slow")}</small>
          </div>
          {logsError&&<div className="preview-error preview-logs-error">{logsError}</div>}
          <pre className="preview-logs">{logs||(ownerUnavailable?t("preview.logsEmpty.owner"):startingNow?t("preview.logsEmpty.starting"):preview.running?t("preview.logsEmpty.running"):t("preview.logsEmpty.idle"))}</pre>
          {!preview.running&&<div className="preview-logs-actions"><button className="ghost-button" onClick={()=>void start()} disabled={startingNow}>{startingNow?t("preview.logsStarting"):t("preview.startPreview")}</button></div>}
        </div>
      </div>
    </div>
    {/* Пауза перед перезагрузкой кадра: dev-сервер успевает пересобрать CSS, а HMR-сборка не
        мигает дважды — сначала своим обновлением, затем полной загрузкой. */}
    {themeOpen&&<ThemePanel projectId={projectId} onClose={()=>setThemeOpen(false)} onApplied={()=>window.setTimeout(()=>setFrameToken(value=>value+1),260)}/>}
  </aside>
  </>;
}

/**
 * Экран запуска вместо пустого кадра: человек видит, на каком этапе сейчас preview, а не
 * решает, что кнопка не сработала, и не жмёт её второй раз.
 */
function StartProgress({progress}:{progress?:PreviewStartProgress}){
  const { t } = useI18n();
  const percent=progress?START_PERCENT[progress.phase]:6;
  // Видимого текста нет: этапы читаются движением полосы, а для экранного диктора
  // состояние остаётся в aria-label — человек не теряет обратную связь.
  const label=progress?progress.message+(progress.detail?". "+progress.detail:""):t("preview.startProgress");
  // Контейнер — режим «Премиума»: его останавливает короткий таймер. Статика и статика
  // с функциями (hybrid) живут дольше, поэтому подпись должна совпадать с фактическим таймером.
  const idleLabel=progress?.mode==="container" ? t("preview.idleContainer") : progress?.mode ? t("preview.idleOther") : "";
  return <div className="preview-starting" role="status" aria-live="polite" aria-label={label}>
    <div className="preview-starting-icon" aria-hidden="true"><NestLoader size={140}/></div>
    <div className="preview-start-track" aria-hidden="true">
      <span className="preview-start-fill" style={{width:percent+"%"}}/>
    </div>
    {idleLabel&&<span className="preview-start-note">{idleLabel}</span>}
  </div>;
}
