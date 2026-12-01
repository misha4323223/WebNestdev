/**
 * Видимость правой колонки предпросмотра на десктопе.
 *
 * До 900 px панель — шторка поверх рабочей области, и там её состояние живёт в `WorkspaceShell`
 * (открыта/закрыта на время). На широком экране это обычная колонка, и её выбор запоминается:
 * человек, убравший предпросмотр ради места под чат, не должен получать его обратно при каждом
 * возврате в проект. Ключ сбрасывается, когда панель снова раскрыта, — состояние по умолчанию
 * остаётся «видно».
 */
const storageKey = "webnestdev.previewCollapsed";

/** Ширина, на которой панель из шторки становится колонкой. Держать в согласии со `styles.css`. */
const drawerQuery = "(max-width: 900px)";

/** Панель сейчас шторка: на телефоне и планшете у неё нет постоянного места в раскладке. */
export function previewPanelDrawer(){
  try{return window.matchMedia(drawerQuery).matches}catch{return false}
}

export function readPreviewCollapsed(){
  try{return localStorage.getItem(storageKey)==="1"}catch{return false}
}

export function writePreviewCollapsed(collapsed:boolean){
  try{
    if(collapsed)localStorage.setItem(storageKey,"1");
    else localStorage.removeItem(storageKey);
  }catch{}
}
