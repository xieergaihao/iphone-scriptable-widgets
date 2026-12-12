// QuickActions Fixed v5.2
// Medium: широкие кнопки, 3 колонки × 2 ряда.
// Без заголовка. Все существующие команды сохранены.

const COLORS = {
  background: "101922",
  tile: "1D2B38",
  border: "293B4C",
  accent: "66DFCA",
  text: "F3F7FB"
};

// 4-е поле — прямая ссылка. Если заполнена, кнопка открывает
// приложение сразу, без захода в «Команды»: Scriptable → приложение.
// Пусто — запускается команда из 3-го поля, как раньше.
// Примеры:
//   Notion:  "notion://www.notion.so/<id страницы>"
//   Maps:    "comgooglemaps://?daddr=<адрес>&directionsmode=transit"
//            "maps://?daddr=<адрес>&dirflg=r"
//   Slack:   "slack://user?team=<T…>&id=<U…>"  (сразу открывает DM)
// «Домой»: меню способов (сначала общественный транспорт, велосипед последним) → Google Maps.
// Адрес спрашивается один раз и хранится в Keychain телефона.
const HOME_KEY = "qa-home-address";
const MODES = [["Транспорт", "transit"], ["Пешком", "walking"], ["На машине", "driving"], ["Велосипед", "bicycling"]];
async function askAddress(current) {
  const a = new Alert();
  a.title = "Домашний адрес";
  a.addTextField("улица, дом или название ЖК", current || "");
  a.addAction("Сохранить");
  a.addCancelAction("Отмена");
  if (await a.presentAlert() === -1) return null;
  const v = a.textFieldValue(0).trim();
  if (v) Keychain.set(HOME_KEY, v);
  return v || null;
}
async function homeMenu() {
  let addr = Keychain.contains(HOME_KEY) ? Keychain.get(HOME_KEY) : await askAddress("");
  if (!addr) return;
  const m = new Alert();
  m.title = "Домой";
  m.message = addr;
  for (const [t] of MODES) m.addAction(t);
  m.addAction("Изменить адрес");
  m.addCancelAction("Отмена");
  const i = await m.presentSheet();
  if (i === -1) return;
  if (i === MODES.length) { await askAddress(addr); return homeMenu(); }
  Safari.open("comgooglemaps://?daddr=" + encodeURIComponent(addr) + "&directionsmode=" + MODES[i][1]);
}
if (typeof args !== "undefined" && args.queryParameters && args.queryParameters.action === "home") {
  await homeMenu();
  Script.complete();
  return;
}
if (typeof args !== "undefined" && args.queryParameters && args.queryParameters.action === "panel-help") {
  const notice = new Alert();
  notice.title = "Меню в виджете";
  notice.message = "Открой средний виджет QuickActions на домашнем экране. Если меню не появилось, проверь версию Scriptable и настройки в Updater.";
  notice.addAction("Понятно");
  await notice.presentAlert();
  Script.complete();
  return;
}

const ACTIONS = [
  ["VPN",          "globe",       "QA VPN",       ""],
  ["Будильник",    "alarm",       "QA Alarm",     ""],
  ["Перевод",      "character.bubble", "QA Translate", "googletranslate://"],
  ["Таймер",       "timer",       "QA Timer",     ""],
  ["Домой",        "house",       "QA Home",      ""],
  ["Slack себе",   "bubble.left", "QA Slack",
    "https://joom-team.slack.com/archives/D07BHUN4B0U"]
];

// Сначала выбор внутри виджета. QA Panel получает одноразовый идентификатор
// только при нажатии на конкретный вариант. Старый флаг "1" не включает панель.
const PANELS = {
  alarm: ["08:00", "08:40", "09:30", "18:00", "19:00", "20:00", "21:00", "22:00", "23:00"],
  timer: ["5", "10", "15", "20", "25", "30", "45", "60", "90"],
  vpn: ["Sota Connect", "Happ Plus"]
};
const PANEL_KEYS = { "QA Alarm": "alarm", "QA Timer": "timer", "QA VPN": "vpn" };
const PANEL_TTL = 120000;
const TOKEN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PREF = "qa-desktop-menu.txt";
const SESSION = "qa-panel-v1.json";
const localPath = (fm, name) => fm.joinPath(fm.documentsDirectory(), name);

function panelMode() {
  if (typeof Script.name !== "function" || typeof FileManager === "undefined") return null;
  try {
    const fm = FileManager.local();
    const path = localPath(fm, PREF);
    const mode = fm.fileExists(path) && fm.readString(path);
    if (mode !== "panel-v1" && mode !== "demo-v1") return null;
    if (Script.name() === "QuickActions") return mode;
    return mode === "demo-v1" ? "unavailable" : null;
  } catch (_) { return "unavailable"; }
}
const mode = panelMode();

function validSession(state) {
  if (!mode || mode === "unavailable" || !state || state.mode !== mode || !Object.keys(PANELS).includes(state.page)) return false;
  const age = Date.now() - state.at;
  return Number.isSafeInteger(state.at) && age >= 0 && age < PANEL_TTL &&
    Array.isArray(state.ids) && state.ids.length === PANELS[state.page].length + 1 &&
    state.ids.every(id => typeof id === "string" && TOKEN.test(id)) &&
    new Set(state.ids).size === state.ids.length;
}

function widgetSession() {
  const fm = FileManager.local();
  const file = localPath(fm, SESSION);
  const action = args.widgetAction;
  if (action) {
    const page = Object.keys(PANELS).find(p => action.id === "qa:" + p);
    if (!page) {
      if (fm.fileExists(file)) fm.remove(file);
      return null;
    }
    const state = { mode, page, at: Date.now(),
      ids: [...PANELS[page], "other"].map(() => UUID.string()) };
    if (!validSession(state)) throw new Error("Неверный идентификатор панели");
    fm.writeString(file, JSON.stringify(state));
    return state;
  }
  if (!fm.fileExists(file)) return null;
  let state;
  try { state = JSON.parse(fm.readString(file)); } catch (_) { return null; }
  return validSession(state) ? state : null;
}

// Фиксируем один выбор для всей панели до обращения к Часам или VPN.
// Второй вызов не может повторно забрать тот же файл.
function claimChoice(id) {
  if (id === "") return "ready";
  if (!mode || !TOKEN.test(id)) return "expired";
  const fm = FileManager.local();
  const file = localPath(fm, SESSION);
  if (!fm.fileExists(file)) return "expired";
  const raw = fm.readString(file);
  const state = JSON.parse(raw);
  if (!validSession(state)) return "expired";
  const index = state.ids.indexOf(id);
  if (index < 0) return "expired";
  const claimed = localPath(fm, "qa-claimed-" + UUID.string() + ".json");
  fm.move(file, claimed);
  try {
    if (fm.readString(claimed) !== raw || panelMode() !== mode) return "expired";
  } finally {
    if (fm.fileExists(claimed)) fm.remove(claimed);
  }
  const value = PANELS[state.page][index] || "other";
  const choice = state.page + "/" + value;
  return mode === "demo-v1" ? "demo/" + choice : choice;
}

if (typeof args !== "undefined" && typeof args.shortcutParameter === "string" &&
    args.shortcutParameter.startsWith("qa-panel:")) {
  let result = "expired";
  try { result = claimChoice(args.shortcutParameter.slice("qa-panel:".length)); } catch (_) {}
  Script.setShortcutOutput(result);
  Script.complete();
  return;
}

function actionURL(shortcut, direct) {
  if (direct && direct.trim()) return direct.trim();
  if ((mode === "demo-v1" || mode === "unavailable" || panelError) && PANEL_KEYS[shortcut])
    return "scriptable:///run/QuickActions?action=panel-help";
  return "shortcuts://run-shortcut?name=" +
    encodeURIComponent(shortcut);
}

// Целые размеры для сетки без обрезания на узких экранах.
const screen = typeof Device === "undefined" ? { width: 430, height: 932 } : Device.screenSize();
const screenW = Math.min(screen.width, screen.height);
const TILE_W = Math.min(104, Math.floor((screenW * 0.85 - 32) / 3));
const TILE_H = screenW <= 375 ? 56 : 61;

const GAP_X = 7;
const GAP_Y = 7;

const ICON = 22;
const LABEL_H = 16;
const INNER_GAP = 4;

const GRID_W = TILE_W * 3 + GAP_X * 2;
const GRID_H = TILE_H * 2 + GAP_Y;

const CONTENT_TOP =
  (TILE_H - ICON - INNER_GAP - LABEL_H) / 2;

// Подпись рисуется по центру всей ширины кнопки.
// Её положение больше не зависит от длины слова.
function labelImage(title) {
  const ctx = new DrawContext();

  ctx.size = new Size(TILE_W, LABEL_H);
  ctx.opaque = false;
  ctx.respectScreenScale = true;

  ctx.setFont(Font.semiboldSystemFont(title.length > 13 && TILE_W < 104 ? 9 : 11));
  ctx.setTextColor(new Color(COLORS.text));
  ctx.setTextAlignedCenter();

  ctx.drawTextInRect(
    title,
    new Rect(3, 1, TILE_W - 6, LABEL_H - 2)
  );

  return ctx.getImage();
}

function addButton(row, action) {
  const [title, symbolName, shortcut, direct] = action;

  const tile = row.addStack();
  tile.layoutVertically();

  tile.size = new Size(TILE_W, TILE_H);
  tile.setPadding(0, 0, 0, 0);
  tile.spacing = 0;

  tile.cornerRadius = 15;
  tile.backgroundColor = new Color(COLORS.tile);
  tile.borderColor = new Color(COLORS.border);
  tile.borderWidth = 0.5;

  const page = interactive && !direct && PANEL_KEYS[shortcut];
  const caption = page && mode === "demo-v1" ? title + " · тест" : title;
  const url = page ? null : actionURL(shortcut, direct);
  if (page) tile.setAction(caption, { id: "qa:" + page });
  else tile.url = url;

  // Одинаковый отступ сверху и снизу.
  tile.addSpacer(CONTENT_TOP);

  // Иконка: точное центрирование фиксированными отступами.
  const iconRow = tile.addStack();
  iconRow.layoutHorizontally();
  iconRow.setPadding(0, 0, 0, 0);
  iconRow.spacing = 0;
  iconRow.size = new Size(TILE_W, ICON);

  iconRow.addSpacer((TILE_W - ICON) / 2);

  const symbol =
    SFSymbol.named(symbolName) ||
    SFSymbol.named("circle");

  symbol.applyFont(Font.systemFont(ICON));

  const image = iconRow.addImage(symbol.image);
  image.imageSize = new Size(ICON, ICON);
  image.applyFittingContentMode();
  const tint = { "QA Alarm": "FFC17A", "QA Timer": "FFC17A",
                 "QA Translate": "94BCFF", "QA Slack": "94BCFF" };
  image.tintColor = new Color(tint[shortcut] || COLORS.accent);
  if (url) image.url = url;

  iconRow.addSpacer((TILE_W - ICON) / 2);

  tile.addSpacer(INNER_GAP);

  // Полноширинная подпись с уже заданным центром.
  const label = tile.addImage(labelImage(caption));
  label.imageSize = new Size(TILE_W, LABEL_H);
  label.applyFittingContentMode();
  if (url) label.url = url;

  tile.addSpacer(CONTENT_TOP);
}

function panelCell(row, title, width, height, color, fontSize, url) {
  const cell = row.addStack();
  cell.size = new Size(width, height);
  cell.centerAlignContent();
  cell.addSpacer();
  const label = cell.addText(title);
  label.textColor = new Color(color);
  label.font = Font.semiboldSystemFont(fontSize);
  label.lineLimit = 1;
  label.minimumScaleFactor = 0.75;
  cell.addSpacer();
  if (url) {
    cell.url = label.url = url;
    cell.backgroundColor = new Color(COLORS.tile);
    cell.cornerRadius = Math.min(14, height / 2);
  }
  return cell;
}

function renderPanel(grid, state) {
  const page = state.page;
  const options = PANELS[page];
  const link = i => "shortcuts://run-shortcut?name=QA%20Panel&input=text&text=" +
    encodeURIComponent(state.ids[i]);
  const title = { alarm: "Будильник", timer: "Таймер", vpn: "Переключить VPN" }[page];
  const side = Math.floor(GRID_W * 0.23);
  const header = grid.addStack();
  const back = panelCell(header, "‹ Назад", side, 27, COLORS.accent, 13);
  back.setAction("Назад", { id: "qa:back" });
  panelCell(header, mode === "demo-v1" ? "Тест · " + (page === "vpn" ? "VPN" : title) : title,
    GRID_W - 2 * side, 27, COLORS.text, 13);
  panelCell(header, page === "vpn" ? "Все" : "Другое", side, 27,
    COLORS.accent, 12, link(options.length));

  const vpn = page === "vpn";
  const columns = vpn ? 2 : 3;
  const rows = options.length / columns;
  const width = (GRID_W - (columns - 1) * GAP_X) / columns;
  const height = Math.floor((GRID_H - 27) / rows) - 4;
  for (let i = 0; i < rows; i++) {
    grid.addSpacer(4);
    const row = grid.addStack();
    for (let j = 0; j < columns; j++) {
      if (j) row.addSpacer(GAP_X);
      const index = i * columns + j;
      const value = options[index];
      const title = page === "timer" ? value + " мин" : value;
      const accent = vpn || (page === "alarm" && value === "08:40");
      panelCell(row, title, width, height, accent ? (vpn ? COLORS.accent : "FFC17A") : COLORS.text,
        vpn ? 16 : 14, link(index));
    }
  }
}

const widget = new ListWidget();
widget.backgroundColor = new Color(COLORS.background);
widget.setPadding(10, 8, 10, 8);
widget.spacing = 0;

// Вертикальное центрирование всей сетки.
widget.addSpacer();

// Горизонтальное центрирование всей сетки.
const centeredRow = widget.addStack();
centeredRow.layoutHorizontally();
centeredRow.setPadding(0, 0, 0, 0);
centeredRow.spacing = 0;
centeredRow.addSpacer();

const grid = centeredRow.addStack();
grid.layoutVertically();
grid.setPadding(0, 0, 0, 0);
grid.spacing = 0;
grid.size = new Size(GRID_W, GRID_H);

const widgetTap = typeof args !== "undefined" && args.widgetAction;
let interactive = !!mode && mode !== "unavailable" && (widgetTap || (config.runsInWidget && config.widgetFamily === "medium")) &&
  typeof grid.setAction === "function" && typeof UUID !== "undefined" &&
  (typeof Device === "undefined" || typeof Device.systemVersion !== "function" || parseInt(Device.systemVersion(), 10) >= 17);
let session = null;
let panelError = false;
if (interactive) {
  try { session = widgetSession(); } catch (_) { interactive = false; panelError = true; }
}
if (session) {
  widget.refreshAfterDate = new Date(session.at + PANEL_TTL);
  renderPanel(grid, session);
} else {
  for (let r = 0; r < 2; r++) {
    const row = grid.addStack();
    row.layoutHorizontally();
    row.setPadding(0, 0, 0, 0);
    row.spacing = 0;
    row.size = new Size(GRID_W, TILE_H);
    for (let c = 0; c < 3; c++) {
      if (c > 0) row.addSpacer(GAP_X);
      addButton(row, ACTIONS[r * 3 + c]);
    }
    if (r === 0) grid.addSpacer(GAP_Y);
  }
}

centeredRow.addSpacer();
widget.addSpacer();

Script.setWidget(widget);

if (config.runsInApp) {
  await widget.presentMedium();
}

Script.complete();
