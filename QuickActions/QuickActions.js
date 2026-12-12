// QuickActions Fixed v5.1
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
const SELF = typeof URLScheme !== "undefined" ? URLScheme.forRunningScript() : "scriptable:///run/QuickActions";

const ACTIONS = [
  ["VPN",          "globe",       "QA VPN",       ""],
  ["Будильник",    "alarm",       "QA Alarm",     ""],
  ["Перевод",      "character.bubble", "QA Translate", "googletranslate://"],
  ["Таймер",       "timer",       "QA Timer",     ""],
  ["Домой",        "house",       "QA Home",      ""],
  ["Slack себе",   "bubble.left", "QA Slack",
    "https://joom-team.slack.com/archives/D07BHUN4B0U"]
];

// Включается в Updater на этом устройстве после установки QA Menu.
// У прежних установок и при ошибке чтения остаются прямые ссылки на команды.
const MENU_INPUTS = { "QA Alarm": "alarm", "QA VPN": "vpn", "QA Timer": "timer", "QA Home": "home" };
function useDesktopMenu() {
  try {
    const local = FileManager.local();
    const path = local.joinPath(local.documentsDirectory(), "qa-desktop-menu.txt");
    return local.fileExists(path) && local.readString(path) === "1";
  } catch (_) {
    return false;
  }
}
const desktopMenu = useDesktopMenu();

function actionURL(shortcut, direct) {
  if (direct && direct.trim()) return direct.trim();
  if (desktopMenu && MENU_INPUTS[shortcut])
    return "shortcuts://run-shortcut?name=QA%20Menu&input=text&text=" + MENU_INPUTS[shortcut];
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

  ctx.setFont(Font.semiboldSystemFont(11));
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

  const url = actionURL(shortcut, direct);

  tile.url = url;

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
  image.url = url;

  iconRow.addSpacer((TILE_W - ICON) / 2);

  tile.addSpacer(INNER_GAP);

  // Полноширинная подпись с уже заданным центром.
  const label = tile.addImage(labelImage(title));
  label.imageSize = new Size(TILE_W, LABEL_H);
  label.applyFittingContentMode();
  label.url = url;

  tile.addSpacer(CONTENT_TOP);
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

for (let r = 0; r < 2; r++) {
  const row = grid.addStack();

  row.layoutHorizontally();
  row.setPadding(0, 0, 0, 0);
  row.spacing = 0;
  row.size = new Size(GRID_W, TILE_H);

  for (let c = 0; c < 3; c++) {
    if (c > 0) {
      row.addSpacer(GAP_X);
    }

    addButton(row, ACTIONS[r * 3 + c]);
  }

  if (r === 0) {
    grid.addSpacer(GAP_Y);
  }
}

centeredRow.addSpacer();
widget.addSpacer();

Script.setWidget(widget);

if (config.runsInApp) {
  await widget.presentMedium();
}

Script.complete();
