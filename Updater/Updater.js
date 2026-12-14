// Updater v5.6: ставит свежие скрипты из GitHub.
// Находит скрипт по содержимому, а не только по имени:
// если QuickActions у тебя лежит как «Untitled Script», обновит его.
// Историю расходов не трогает.

const REPO = "xieergaihao/iphone-scriptable-widgets";
// raw.githubusercontent кэширует ветку main ~5 минут. Берём точный коммит,
// чтобы сразу получать последнюю версию.
let REF = "main";
try {
  const r = new Request("https://api.github.com/repos/" + REPO + "/commits/main");
  r.headers = { "Accept": "application/vnd.github.sha" };
  r.timeoutInterval = 10;
  const sha = (await r.loadString()).trim();
  if (/^[0-9a-f]{40}$/.test(sha)) REF = sha;
} catch (_) {}
const RAW = "https://raw.githubusercontent.com/" + REPO + "/" + REF + "/";

// Обе сборки используют одну папку. Имя скрипта на телефоне может быть любым.
const SPEND = new RegExp("const FOLDER = \"Spend" + "Widget-data-v1\"");
const CN = /^\s*\/\/\s*SpendWidget CN\b/m;
const MYDAY = /^\s*\/\/ MyDay v\d+\b/;
// [путь в репозитории, имя по умолчанию, признак в коде]
const FILES = [
  ["SpendWidget/SpendWidget.js", "SpendWidget", SPEND],
  ["SpendWidget/SpendWidget-CN.js", "SpendWidget-CN", SPEND],
  ["QuickActions/QuickActions.js", "QuickActions", /^\/\/ QuickActions/],
  ["MyDayWidget/MyDayWidget.js", "MyDay", MYDAY],
  ["BodyWidget/BodyWidget.js", "BodyWidget", /^\/\/ BodyWidget v/],
  ["Body/Тело.js", "Тело", /^\/\/ Тело v/],
  ["Updater/Updater.js", "Updater", /^\/\/ Updater/]
];

const fm = FileManager.iCloud().fileExists(module.filename)
  ? FileManager.iCloud()
  : FileManager.local();
const dir = module.filename.slice(
  0, module.filename.lastIndexOf("/")
);

// Scriptable дописывает цвет, значок и настройки в начало файла.
// Оставляем этот блок на устройстве и сравниваем только исходный код.
function splitScript(code) {
  const match = code.match(/^\uFEFF?\s*\/\/ Variables used by Scriptable\.[^\r\n]*\r?\n(?:[ \t]*\/\/ (?:These must be|icon-color:|icon-glyph:|share-sheet-inputs:|always-run-in-app:)[^\r\n]*\r?\n)*(?:[ \t]*\r?\n)*/i);
  const header = match ? match[0] : "";
  const body = code.slice(header.length);
  const comparable = body.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  return { header, body, comparable };
}

function localScripts() {
  return fm.listContents(dir)
    .filter(n => n.endsWith(".js"))
    .map(n => {
      const path = fm.joinPath(dir, n);
      try {
        if (fm.isFileStoredIniCloud && fm.isFileStoredIniCloud(path) &&
            fm.isFileDownloaded && !fm.isFileDownloaded(path))
          return { name: n.slice(0, -3), path, code: null };
        const code = fm.readString(path);
        return { name: n.slice(0, -3), path, code, ...splitScript(code) };
      } catch (_) {
        return { name: n.slice(0, -3), path, code: null };
      }
    });
}

const report = [];
const scripts = localScripts();
let failed = false;

for (const [path, defaultName, sign] of FILES) {
  try {
    if (scripts.some(s => s.name === defaultName && s.code == null))
      throw new Error("Не удалось прочитать файл. Загрузи его из iCloud и повтори.");

    let targets = scripts.filter(s => s.code && sign.test(s.body));
    if (sign === MYDAY) {
      // Эти признаки есть во всех выпусках MyDay с v4, включая переименованные.
      targets = targets.filter(s => s.body.includes("myday-weather-cache.json") &&
        s.body.includes("WORK_CALENDAR_NAME"));
    }
    if (sign === SPEND) {
      const cn = defaultName === "SpendWidget-CN";
      const installed = targets.length || scripts.some(s => s.name === "SpendWidget-CN");
      targets = targets.filter(s => CN.test(s.code) === cn);
      // При первой установке ставим обычную версию, далее обновляем только имеющиеся.
      if (!targets.length && (cn || installed)) continue;
    }
    if (!targets.length) {
      const target = fm.joinPath(dir, defaultName + ".js");
      if (fm.fileExists(target)) throw new Error("Файл уже есть, но скрипт не распознан");
      targets = [{ name: defaultName, path: target, code: null }];
    }

    const req = new Request(RAW + encodeURI(path) + "?t=" + Date.now());
    req.timeoutInterval = 15;
    const code = await req.loadString();

    if (req.response.statusCode !== 200 || code.length < 200)
      throw new Error("HTTP " + req.response.statusCode);

    // Синтаксис проверяем до записи, чтобы не сломать рабочий скрипт.
    new (Object.getPrototypeOf(async function () {}).constructor)(code);

    const fresh = splitScript(code);
    for (const t of targets) {
      if (t.comparable === fresh.comparable) {
        report.push("= " + t.name);
        continue;
      }
      if (t.code !== null)
        fm.writeString(t.path + ".bak", t.code);
      fm.writeString(t.path, t.header ? t.header + fresh.body : code);
      report.push((t.code === null ? "+ " : "↑ ") + t.name);
    }
  } catch (e) {
    failed = true;
    report.push("✗ " + path + ": " + e.message);
  }
}

// Запоминаем установленную версию: «Мой день» по ней понимает, что есть обновление
if (!failed && REF !== "main") {
  try {
    const lfm = FileManager.local();
    lfm.writeString(lfm.joinPath(lfm.documentsDirectory(), "updater-state.json"),
      JSON.stringify({ sha: REF, at: new Date().toISOString() }));
  } catch (_) {}
}

const text = report.join("\n");

function downloadShortcut(name) {
  Safari.open(RAW + "Shortcuts/" + encodeURIComponent(name) + ".shortcut");
}

function readPanelSettings() {
  const local = FileManager.local();
  const path = local.joinPath(local.documentsDirectory(), "qa-desktop-menu.txt");
  const session = local.joinPath(local.documentsDirectory(), "qa-panel-v1.json");
  const installed = fm.joinPath(dir, "QuickActions.js");
  let supported = false;
  try {
    supported = fm.fileExists(installed) && fm.readString(installed).includes('const SESSION = "qa-panel-v1.json"') &&
      parseInt(Device.systemVersion(), 10) >= 17 && typeof UUID !== "undefined" &&
      typeof new ListWidget().addStack().setAction === "function";
  } catch (_) {}
  let current = null;
  try {
    current = local.fileExists(path) ? local.readString(path) : "0";
  } catch (_) {}
  const usesPanel = supported && ["panel-v1", "demo-v1"].includes(current);
  return { local, path, session, current, supported, usesPanel };
}

async function desktopMenuSettings({ local, path, session, current, supported, usesPanel }) {
  const menu = new Alert();
  menu.title = "Меню внутри виджета";
  const status = current === null ? "Не удалось прочитать режим." :
    current === "demo-v1" ? "Тест." : current === "panel-v1" ? "Включено." : "Выключено.";
  menu.message = status + (supported
    ? " Добавь QA Panel в «Команды». Для проверки выбери тест и дождись пометки «тест» на кнопках. Старые кнопки ещё могут сработать."
    : " Проверь обновление QuickActions, имя скрипта, iOS 17+ и Scriptable 1.8+.");
  if (supported) {
    menu.addAction("Скачать QA Panel");
    menu.addAction("Тест без изменений");
    menu.addAction("Включить");
  }
  menu.addAction("Вернуть прямой запуск");
  if (usesPanel) menu.addAction("Скачать QA Alarm");
  menu.addCancelAction("Отмена");
  const choice = await menu.presentSheet();
  if (choice < 0) return;
  if (supported && choice === 0) return downloadShortcut("QA Panel");
  if (usesPanel && choice === 4) return downloadShortcut("QA Alarm");
  const next = supported ? [null, "demo-v1", "panel-v1", "0"][choice] : "0";
  if (!next || current === next) return;
  if (local.fileExists(session)) local.remove(session);
  local.writeString(path, next);
}

if (config.runsInApp) {
  // Встроенное меню передаёт выбранное время в QA Panel. При прямом
  // запуске время выбирают в самой QA Alarm. Скачивание не меняет режим.
  const panel = readPanelSettings();
  const alarm = panel.usesPanel ? "QA Panel" : "QA Alarm";
  const unknown = panel.current === null && panel.supported;
  const a = new Alert();
  a.title = "Updater 5.6";
  a.message = text +
    "\n\n↑ обновлён · + установлен · = без изменений" +
    (unknown ? "\n\nРежим неизвестен. Для меню в виджете выбери QA Panel." :
      "\n\nБудильник использует «" + alarm + "». В «Командах» выбери «Заменить».");
  const names = [alarm, "QA VPN", "Перевод экрана", "Ответ голосом"];
  if (unknown) names.unshift("QA Panel");
  names.forEach((name, i) => a.addAction(i === 0 && !unknown
    ? "Обновить будильник" : "Скачать " + name));
  a.addAction("Меню внутри виджета");
  a.addCancelAction("Готово");
  const choice = await a.presentSheet();
  if (choice >= 0 && choice < names.length) {
    downloadShortcut(names[choice]);
  } else if (choice === names.length) {
    await desktopMenuSettings(panel);
  }
} else {
  Script.setShortcutOutput(text);
}

Script.complete();
