// BodyWidget v2.12 — Scriptable medium widget
// Сон, шаги и пульс покоя из Apple Health (туда их пишет Google Health / Fitbit).
// Данные приходят из команды «Тело: обновить» через Run Script с параметром-словарём:
//   steps — шаги за сегодня, sleepMin — сон за ночь в минутах, restingHR — пульс покоя.
//   restingHRDay — дата измерения (ГГГГ-ММ-ДД). Без даты пульс только для показа.
// Сам Scriptable читать Apple Health не умеет, поэтому нужна команда.

const FOLDER = "BodyWidget-data-v1";
const KEEP_DAYS = 60;
const C = {
  bg: "101922", card: "1D2B38", text: "F3F7FB", soft: "A6B9CA",
  mint: "66DFCA", warn: "FFC17A", bar: "405B72"
};
const DEFAULTS = { stepsGoal: 8000, sleepGoalMin: 450 };

const fm = FileManager.local();
const root = fm.joinPath(fm.documentsDirectory(), FOLDER);
if (!fm.fileExists(root)) fm.createDirectory(root, true);
const dataPath = fm.joinPath(root, "days.json");
const appleHRPath = fm.joinPath(root, "apple-rhr.json");
const settingsPath = fm.joinPath(root, "settings.json");

function pad(n) { return String(n).padStart(2, "0"); }
function localDay(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function addDays(d, n) { const v = new Date(d); v.setDate(v.getDate() + n); return v; }

function readJSON(path, fallback, strict = false) {
  try {
    // .previous остаётся при прерывании замены, .tmp — в прошлых версиях.
    const src = [path, path + ".previous", path + ".tmp"].find(p => fm.fileExists(p));
    if (src) {
      const value = JSON.parse(fm.readString(src));
      const isRecord = x => x && typeof x === "object" && !Array.isArray(x);
      if (!isRecord(value) || (strict && !Object.entries(value).every(([key, day]) =>
          /^\d{4}-\d\d-\d\d$/.test(key) && isRecord(day))))
        throw new Error("Некорректная структура данных");
      return value;
    }
  } catch (_) {
    if (strict) throw new Error("Не удалось прочитать историю. Запись остановлена.");
  }
  return fallback;
}
function writeJSON(path, obj) {
  const tmp = path + "." + Date.now() + "-" + Math.random().toString(36).slice(2) + ".tmp";
  const previous = path + ".previous";
  const data = JSON.stringify(obj);
  try {
    fm.writeString(tmp, data);
    if (fm.readString(tmp) !== data) throw new Error("Не удалось проверить запись");
    if (fm.fileExists(path)) {
      if (fm.fileExists(previous)) fm.remove(previous);
      fm.move(path, previous);
    }
    try {
      fm.move(tmp, path);
    } catch (error) {
      if (!fm.fileExists(path) && fm.fileExists(previous)) fm.move(previous, path);
      throw error;
    }
    if (fm.fileExists(previous)) fm.remove(previous);
  } finally {
    if (fm.fileExists(tmp)) fm.remove(tmp);
  }
}
function settings() { return { ...DEFAULTS, ...readJSON(settingsPath, {}) }; }

// Команды отдают значения по-разному: числом, строкой «7 532 шаг», «58 уд/мин»,
// списком значений. Берём число; для списка — сумму (шаги, отрезки сна).
function num(v, sumList = true) {
  if (v == null || v === "") return null;
  if (Array.isArray(v)) {
    const xs = v.map(x => num(x, false)).filter(x => x != null);
    if (!xs.length) return null;
    return sumList ? xs.reduce((a, b) => a + b, 0) : xs[xs.length - 1];
  }
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  // Команды отдают список значений строкой через перевод строки: «3454\n0».
  if (typeof v === "string" && /[\r\n]/.test(v.trim()))
    return num(v.split(/[\r\n]+/).filter(x => x.trim()), sumList);
  const s = String(v).replace(/[\s  ]/g, "").replace(/,(?=\d{3}\b)/g, "").replace(",", ".");
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

// Даты отрезков сна приходят текстом: «Oct 22, 2026 at 1:23 AM», «22 Oct 2026 at 01:23», ISO.
const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
function parseLooseDate(x) {
  if (x instanceof Date) return isNaN(x) ? null : x;
  if (typeof x === "number") return new Date(x > 1e12 ? x : x * 1000);
  const t = String(x).replace(/[  ]/g, " ").trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(t)) { const d = new Date(t); return isNaN(d) ? null : d; }
  const mon = t.toLowerCase().match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/);
  const tm = t.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?/);
  const rest = t.replace(tm ? tm[0] : "", " ");
  const nums = (rest.match(/\d+/g) || []).map(Number);
  let y, m, d;
  if (mon) {
    m = MONTHS.indexOf(mon[1]);
    y = nums.find(n => n > 1900); d = nums.find(n => n >= 1 && n <= 31);
  } else {
    const dm = rest.match(/(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})/);
    if (!dm) return null;
    const a = dm.slice(1, 4).map(Number);
    if (a[0] > 1900) { y = a[0]; m = a[1] - 1; d = a[2]; } else { d = a[0]; m = a[1] - 1; y = a[2] < 100 ? 2000 + a[2] : a[2]; }
  }
  if (y == null || d == null || m < 0 || !tm) return null;
  let h = Number(tm[1]);
  const ap = (tm[4] || "").toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  return new Date(y, m, d, h, Number(tm[2]), Number(tm[3] || 0));
}
function listOf(v) {
  if (Array.isArray(v)) return v;
  if (v instanceof Date) return [v];
  if (v == null) return [];
  return String(v).split(/[\r\n]+/).map(x => x.trim()).filter(Boolean);
}
// Отрезки сна из разных источников и фаз перекрываются. Склеиваем интервалы и считаем
// реальное время сна, без двойного счёта.
function mergedSleepMin(starts, ends) {
  const a = listOf(starts).map(parseLooseDate), b = listOf(ends).map(parseLooseDate);
  if (!a.length || a.length !== b.length || a.some(x => !x) || b.some(x => !x)) return null;
  const iv = a.map((s, i) => [s.getTime(), b[i].getTime()]).filter(([s, e]) => e > s).sort((p, q) => p[0] - q[0]);
  let total = 0, cs = null, ce = null;
  for (const [s, e] of iv) {
    if (cs == null || s > ce) { if (cs != null) total += ce - cs; cs = s; ce = e; }
    else if (e > ce) ce = e;
  }
  if (cs != null) total += ce - cs;
  return total / 60000;
}

// Команды отдают длительность отрезков сна как «16:00» (мм:сс) или «1:05:00» (ч:мм:сс),
// списком через перевод строки. Суммируем в минуты.
function clockMin(v) {
  const parts = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[\r\n]+/) : [];
  const xs = parts.map(x => x.trim()).filter(Boolean);
  if (!xs.length || !xs.every(x => /^\d+(:\d{1,2}){1,2}$/.test(x))) return null;
  let sec = 0;
  for (const x of xs) {
    const n = x.split(":").map(Number);
    sec += n.length === 3 ? n[0] * 3600 + n[1] * 60 + n[2] : n[0] * 60 + n[1];
  }
  return sec / 60;
}

// Один отрезок длительности → минуты: «16:00» (мм:сс), «1:05:00» (ч:мм:сс) или число секунд.
function durMin(x) {
  const t = String(x).trim();
  if (/^\d+(:\d{1,2}){1,2}$/.test(t)) {
    const n = t.split(":").map(Number);
    return n.length === 3 ? n[0] * 60 + n[1] + n[2] / 60 : n[0] + n[1] / 60;
  }
  const v = Number(t.replace(",", "."));
  return Number.isFinite(v) ? v / 60 : null;
}
// Сумма по каждому источнику отдельно и максимум из них: если один и тот же сон
// или шаги пишут два приложения (Google Health и iPhone), они не складываются дважды.
function maxBySource(values, sources, toNum, keep) {
  const sums = {};
  values.forEach((v, i) => {
    if (keep && !keep(i)) return;
    const n = toNum(v);
    if (n == null) return;
    const src = String(sources[i] || "?").trim();
    sums[src] = (sums[src] || 0) + n;
  });
  const xs = Object.values(sums);
  return xs.length ? Math.max(...xs) : null;
}

function validRestingHR(value) { return Number.isFinite(value) && value >= 25 && value <= 150; }

function unpack(p) {
  let v = p;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch (_) { v = {}; } }
  if (!v || typeof v !== "object") v = {};
  const norm = k => String(k).toLowerCase().replace(/[^a-zа-я0-9]/g, "");
  const idx = {};
  for (const k of Object.keys(v)) idx[norm(k)] = v[k];
  const pick = (...keys) => { for (const k of keys) if (idx[norm(k)] != null) return idx[norm(k)]; return null; };
  const stepRaw = pick("steps", "Steps", "шаги");
  const stepVals = listOf(stepRaw), stepSrc = listOf(pick("stepsSource"));
  // Если источники переданы, но не сопоставимы с измерениями,
  // не складываем данные телефона и браслета. Предыдущее число сохраняется.
  let steps;
  if (!("stepssource" in idx) || (!stepSrc.length && stepVals.length <= 1)) steps = num(stepRaw);
  else if (stepSrc.length === stepVals.length && stepSrc.every(x => x != null && String(x).trim()))
    steps = maxBySource(stepVals, stepSrc, x => num(x, false));
  else steps = null;
  const sleepRaw = pick("sleepMin", "sleep", "Sleep", "сон");
  // Новый шорткат передаёт фазы и источники: считаем только сон (без «В кровати» и «Бодрствование»)
  const durs = listOf(sleepRaw), stages = listOf(pick("sleepStage")), sleepSrc = listOf(pick("sleepSource"));
  let bySource = null;
  const hasStages = "sleepstage" in idx;
  const missingSleepSource = "sleepsource" in idx &&
    (sleepSrc.length !== durs.length || sleepSrc.some(x => x == null || !String(x).trim()));
  if (stages.length && stages.length === durs.length && !missingSleepSource &&
      stages.every(x => x != null && String(x).trim())) {
    bySource = maxBySource(durs, sleepSrc, durMin,
      i => !/in[ _-]?bed|awake|в кровати|в постели|бодрств|清醒|醒着|醒著|在床|卧床|臥床/i.test(stages[i]));
  }
  // Если в списке только бодрствование или фазы не совпали с длительностями,
  // нельзя повторно сложить все интервалы как сон.
  let sleepMin = hasStages ? bySource : mergedSleepMin(pick("sleepStart", "start", "startDate"), pick("sleepEnd", "end", "endDate"));
  const rawText = sleepRaw == null ? "" : String(sleepRaw).trim();
  let how = bySource != null ? "по источникам" : sleepMin != null ? "интервалы" : !("sleepmin" in idx) ? "в команде нет sleepMin" : !rawText ? "в Health нет сна за сутки" : "";
  if (hasStages && sleepMin == null) how = "нет распознанных фаз сна";
  if (!hasStages && !missingSleepSource && sleepMin == null) {
    sleepMin = clockMin(sleepRaw);
    if (sleepMin != null && sleepSrc.length)
      sleepMin = maxBySource(durs, sleepSrc, durMin);
    // Совместимость со старой командой без источников и фаз.
    else if (sleepMin != null && sleepMin > 660 && durs.length > 1) sleepMin /= 2;
    if (sleepMin != null) how = "отрезки";
  }
  if (!hasStages && !missingSleepSource && sleepMin == null) {
    sleepMin = sleepSrc.length
      ? maxBySource(durs, sleepSrc, x => num(x, false)) : num(sleepRaw);
    const sleepH = num(pick("sleepHours"));
    if (sleepMin == null && sleepH != null) sleepMin = sleepH * 60;
    // Длительность может прийти в секундах, минутах или часах.
    if (sleepMin != null && sleepMin > 1440) sleepMin = sleepMin / 60;
    else if (!("sleepmin" in idx) && sleepH == null && sleepMin > 0 && sleepMin < 24) sleepMin = sleepMin * 60;
  }
  if (!how) how = sleepMin != null ? "число" : "не распознано: «" + rawText.slice(0, 24) + "»";
  const restingHR = num(pick("restingHR", "rhr", "RestingHR", "пульс"), false);
  return {
    steps: steps != null && steps >= 0 && steps < 200000 ? Math.round(steps) : null,
    sleepMin: sleepMin != null && sleepMin > 0 && sleepMin <= 1440 ? Math.round(sleepMin) : null,
    how,
    restingHR: validRestingHR(restingHR) ? Math.round(restingHR) : null,
    restingHRDay: String(pick("restingHRDay") ?? "").trim()
  };
}

function ingest(param, dryRun = false) {
  const v = unpack(param);
  const key = localDay(new Date());
  const dated = v.restingHR != null && v.restingHRDay === key;
  const undated = v.restingHR != null && !v.restingHRDay;
  const hasDay = v.steps != null || v.sleepMin != null || dated;
  if (!hasDay && !undated) return "Пусто: не записано";
  const days = dryRun ? {} : readJSON(dataPath, {}, true);
  const d = days[key] || {};
  if (hasDay) {
    if (v.steps != null) d.steps = Math.max(v.steps, d.steps || 0);
    if (v.sleepMin != null) d.sleepMin = v.sleepMin;
    if (dated) {
      d.restingHR = v.restingHR;
      d.restingHRDay = key;
    }
    // Почему сна нет — показываем в плитке, чтобы не гадать
    d.sleepNote = d.sleepMin != null ? null : v.how;
    d.updatedAt = new Date().toISOString();
    days[key] = d;
    const cutoff = localDay(addDays(new Date(), -KEEP_DAYS));
    for (const k of Object.keys(days)) if (k < cutoff) delete days[k];
    if (!dryRun) writeJSON(dataPath, days);
  }
  // Health и Health Morning передают последнее число без даты измерения.
  // Не приписываем ему дату запуска команды, даже если больше ничего не пришло.
  if (!dryRun && (undated || dated)) {
    const last = readJSON(appleHRPath, {}).restingHR;
    if (undated && last !== v.restingHR) writeJSON(appleHRPath, { restingHR: v.restingHR });
    if (dated && last != null) writeJSON(appleHRPath, {});
  }
  const hrText = undated ? v.restingHR + " (без даты)" : dated ? v.restingHR : "—";
  if (!hasDay) return "Пульс " + hrText;
  return (dryRun ? "Без записи: сон " : "Записано: сон ") + fmtSleep(d.sleepMin) + ", шаги " + (d.steps ?? "—") + ", пульс " + hrText +
    "\n[сон: " + v.how + "]";
}

function fmtSleep(min) {
  if (min == null) return "—";
  return Math.floor(min / 60) + " ч " + pad(min % 60) + " мин";
}
function fmtInt(n) { return n == null ? "—" : n.toLocaleString("ru-RU"); }
function avg(xs) { const v = xs.filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }

function lastDays(days, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = localDay(addDays(new Date(), -i));
    out.push({ key: k, ...(days[k] || {}) });
  }
  return out;
}

function txt(stack, value, size, color, bold = false) {
  const t = stack.addText(String(value));
  t.font = bold ? Font.semiboldSystemFont(size) : Font.systemFont(size);
  t.textColor = new Color(color);
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.6;
  return t;
}

function contentWidth() {
  const d = typeof Device === "undefined" ? {width: 390, height: 844} : Device.screenSize();
  return Math.min(325, Math.floor(Math.min(d.width, d.height) * 0.85) - 26);
}

function tile(row, title, value, sub, subColor) {
  const c = row.addStack();
  c.layoutVertically();
  c.backgroundColor = new Color(C.card);
  c.cornerRadius = 11;
  c.setPadding(5, 6, 5, 6);
  c.size = new Size(Math.min(76, Math.floor((contentWidth() - 15) / 4)), 0);
  txt(c, title, 9, C.soft, true);
  txt(c, value, 15, C.text, true);
  txt(c, sub, 9, subColor || C.soft);
  return c;
}

function validSteps(n) { return Number.isInteger(n) && n >= 0 && n < 200000; }

function stepTile(row, count, goal) {
  if (!validSteps(count)) return tile(row, "Шаги", "—", "нет данных");
  if (!Number.isSafeInteger(goal) || goal <= 0) return tile(row, "Шаги", fmtInt(count), "без цели");
  const balance = count - goal;
  // Процент в заголовке освобождает нижнюю строку для точного остатка.
  // 7 999 из 8 000 ещё не 100%.
  const pct = balance >= 0 ? 100 : Math.min(99, Math.round(count * 100 / goal));
  const detail = balance < 0 ? "ещё " + fmtInt(-balance) :
    balance > 0 ? "сверх " + fmtInt(balance) : "цель взята";
  return tile(row, "Шаги · " + pct + "%", fmtInt(count), detail, balance >= 0 ? C.mint : C.soft);
}

// Готовность 0–100 по тому, что есть в Health: сон к цели и пульс покоя к своей норме за 7 дней.
// Это наша оценка, не Fitbit Daily Readiness (её Google Health в Apple Health не передаёт, как и HRV).
function readiness(today, prev, goalMin) {
  if (today.sleepMin == null && today.restingHR == null && today.hrv == null) return null;
  let score = 0, weight = 0;
  // Вариабельность пульса (HRV) к своей норме за 7 дней — главный сигнал восстановления
  const hrvAvg = avg(prev.map(d => d.hrv));
  if (today.hrv != null && hrvAvg) {
    const r = Math.max(0, Math.min(1, 0.75 + (today.hrv / hrvAvg - 1) * 2.5));
    score += r * 40; weight += 40;
  }
  if (today.sleepMin != null) {
    const r = Math.min(today.sleepMin / goalMin, 1.1) / 1.1;
    score += r * 35; weight += 35;
  }
  const hrAvg = avg(prev.map(d => d.restingHR));
  if (today.restingHR != null && hrAvg != null) {
    const r = Math.max(0, Math.min(1, 0.75 - (today.restingHR - hrAvg) * 0.12));
    score += r * 25; weight += 25;
  }
  return weight ? Math.round(score / weight * 100) : null;
}

// Данные Google Health (Fitbit Air), которые мак кладёт в iCloud-папку Scriptable.
// Там есть HRV, которого нет в Apple Health. Сон, пульс и HRV берём оттуда, шаги — максимум.
const googlePath = fm.joinPath(root, "google.json");
function snapshotTime(g) {
  if (!g || !g.days || typeof g.days !== "object" || Array.isArray(g.days) || !Object.keys(g.days).length) return 0;
  return Date.parse(g.generatedAt) || 0;
}
function googleDays() {
  const local = readJSON(googlePath, null);
  let cloud = null;
  try {
    const ic = FileManager.iCloud();
    const p = ic.joinPath(ic.documentsDirectory(), "BodyWidget-google.json");
    if (ic.fileExists(p)) cloud = JSON.parse(ic.readString(p));
  } catch (_) {}
  // Из-за сбоя сети копия с gist может быть старше той, что уже есть в iCloud.
  if (snapshotTime(cloud) > snapshotTime(local)) return { ...cloud, via: "iCloud" };
  return snapshotTime(local) ? { ...local, via: "gist" } : null;
}
function mergeGoogle(days) {
  const g = googleDays();
  if (!g || !g.days) return null;
  for (const [k, v] of Object.entries(g.days)) {
    if (!v || typeof v !== "object" || !/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
    const d = days[k] = { ...(days[k] || {}) };
    if (validRestingHR(v.restingHR)) d.restingHR = v.restingHR;
    for (const f of ["sleepMin", "hrv", "deepMin", "remMin", "resp", "tempDev"])
      if (Number.isFinite(v[f])) d[f] = v[f];
    if (typeof v.bedtime === "string") d.bedtime = v.bedtime;
    if (validSteps(v.steps)) d.steps = Math.max(v.steps, validSteps(d.steps) ? d.steps : 0);
  }
  return g.generatedAt || null;
}

// Старые версии писали последнее значение Apple в день синхронизации.
// Отделяем его от дневных измерений только в памяти, до добавления данных Google.
function separateAppleHR(days) {
  const today = localDay(new Date());
  let latest = "", legacy = null;
  for (const [k, d] of Object.entries(days)) {
    if (!d || typeof d !== "object" || !/^\d{4}-\d\d-\d\d$/.test(k)) continue;
    const valid = validRestingHR(d.restingHR);
    if (valid && k <= today && k > latest) {
      latest = k;
      legacy = d.restingHRDay ? null : d.restingHR;
    }
    if (!valid || d.restingHRDay !== k) {
      delete d.restingHR;
      if (d.steps == null && d.sleepMin == null) delete d.updatedAt;
    }
  }
  const last = readJSON(appleHRPath, {}).restingHR;
  return validRestingHR(last) ? last : legacy;
}

function render() {
  const s = settings();
  const days = readJSON(dataPath, {});
  const undatedHR = separateAppleHR(days);
  const googleAt = mergeGoogle(days);
  const history = lastDays(days, 8);
  const week = history.slice(1);
  const today = week[week.length - 1];
  const prev = history.slice(0, -1);

  const w = new ListWidget();
  w.backgroundColor = new Color(C.bg);
  w.setPadding(10, 13, 9, 13);
  // Тап по виджету запускает команду обновления (имя — в Parameter виджета).
  const sc = String(args.widgetParameter || "").trim() || "Health";
  w.url = "shortcuts://run-shortcut?name=" + encodeURIComponent(sc);

  const head = w.addStack();
  head.centerAlignContent();
  const icon = head.addImage(SFSymbol.named("waveform.path.ecg").image);
  icon.tintColor = new Color(C.mint);
  icon.imageSize = new Size(15, 14);
  head.addSpacer(5);
  txt(head, "Тело", 13, C.text, true);
  head.addSpacer();
  const times = [today.updatedAt, googleAt].filter(Boolean).map(t => new Date(t)).filter(d => !isNaN(d));
  const upd = times.length ? new Date(Math.max(...times)) : null;
  // Две последние ночи без сна при свежих шагах — Google Health перестал писать сон в Health
  const yest = week[5] || {};
  const syncBroken = upd && today.sleepMin == null && yest.sleepMin == null && (today.steps != null || yest.steps != null);
  const ready = readiness(today, prev, s.sleepGoalMin);
  if (syncBroken) txt(head, "сна нет 2 ночи — открой Google Health", 9, C.warn, true);
  else {
    if (ready != null) {
      txt(head, "готовность ", 11, C.soft);
      txt(head, String(ready), 12, ready >= 70 ? C.mint : ready >= 50 ? C.text : C.warn, true);
      head.addSpacer(9);
    }
    const stamp = upd ? pad(upd.getHours()) + ":" + pad(upd.getMinutes()) : "";
    const stale = googleAt && Date.now() - Date.parse(googleAt) > 3 * 3600000;
    const recent = upd && localDay(upd) === today.key;
    txt(head, stale ? "Google · >3 ч" : recent ? stamp : "нет данных за сегодня",
      10, recent && !stale ? C.soft : C.warn);
  }
  w.addSpacer(6);

  const row = w.addStack();
  // Сон
  const mean = avg(prev.map(d => d.sleepMin));
  const sleepAvg = mean == null ? null : Math.round(mean);
  const sleepOk = today.sleepMin != null && today.sleepMin >= s.sleepGoalMin;
  tile(row, "Сон", today.sleepMin != null ? Math.floor(today.sleepMin / 60) + "ч " + pad(today.sleepMin % 60) : "—",
    today.sleepMin == null && today.sleepNote ? today.sleepNote :
    sleepAvg != null ? "в ср. " + Math.floor(sleepAvg / 60) + "ч " + pad(Math.round(sleepAvg % 60)) : "цель " + Math.round(s.sleepGoalMin / 6) / 10 + " ч",
    today.sleepMin == null ? C.soft : sleepOk ? C.mint : C.warn);
  row.addSpacer();
  // HRV из Google Health: выше своей нормы — хорошо
  const hrvAvg = avg(prev.map(d => d.hrv));
  const pctH = today.hrv != null && hrvAvg ? Math.round((today.hrv / hrvAvg - 1) * 100) : null;
  tile(row, "HRV", today.hrv != null ? Math.round(today.hrv) + " мс" : "—",
    pctH != null ? (pctH >= 0 ? "↑ " : "↓ ") + Math.abs(pctH) + "% к 7д" : hrvAvg ? "ср. " + Math.round(hrvAvg) : "нет данных",
    pctH == null ? C.soft : pctH <= -10 ? C.warn : C.mint);
  row.addSpacer();
  // Пульс покоя: ниже среднего — хорошо
  const hrAvg = avg(prev.map(d => d.restingHR));
  const shownHR = today.restingHR ?? undatedHR;
  let hrSub = today.restingHR != null ? "уд/мин" : shownHR != null ? "без даты" : "нет данных";
  let hrColor = C.soft;
  if (today.restingHR != null && hrAvg != null) {
    const dlt = Math.round(today.restingHR - hrAvg);
    hrSub = (dlt > 0 ? "↑ " + dlt : dlt < 0 ? "↓ " + Math.abs(dlt) : "= ") + " к 7д";
    hrColor = dlt >= 3 ? C.warn : C.mint;
  }
  tile(row, "Пульс", shownHR != null ? shownHR + " уд" : "—", hrSub, hrColor);
  row.addSpacer();
  stepTile(row, today.steps, s.stepsGoal);

  w.addSpacer(4);

  // Сон за 7 ночей: столбики, цель — пунктир
  const W = 610, H = 80, top = 22, bottom = 58, bw = 32;
  const ctx = new DrawContext();
  ctx.size = new Size(W, H);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const max = Math.max(s.sleepGoalMin * 1.2, ...week.map(d => d.sleepMin || 0));
  const cell = W / 7;
  const goalY = bottom - (s.sleepGoalMin / max) * (bottom - top);
  ctx.setFillColor(new Color(C.soft, 0.5));
  for (let x = 0; x < W; x += 14) ctx.fillRect(new Rect(x, goalY, 7, 1.5));
  ctx.setTextAlignedCenter();
  week.forEach((d, i) => {
    const h = d.sleepMin ? Math.max(4, (d.sleepMin / max) * (bottom - top)) : 3;
    ctx.setFillColor(new Color(!d.sleepMin ? C.card : i === 6 ? C.mint : d.sleepMin < s.sleepGoalMin ? C.warn : C.bar));
    ctx.fillRect(new Rect(i * cell + (cell - bw) / 2, bottom - h, bw, h));
    // Подпись над столбиком: часы:минуты сна
    if (d.sleepMin) {
      ctx.setFont(Font.semiboldSystemFont(15));
      ctx.setTextColor(new Color(C.text));
      ctx.drawTextInRect(Math.floor(d.sleepMin / 60) + ":" + pad(d.sleepMin % 60),
        new Rect(i * cell, bottom - h - 19, cell, 18));
    }
    ctx.setFont(Font.mediumSystemFont(16));
    ctx.setTextColor(new Color(C.soft));
    ctx.drawTextInRect(d.key.slice(8), new Rect(i * cell, 61, cell, 18));
  });
  const img = w.addImage(ctx.getImage());
  img.imageSize = new Size(Math.min(305, contentWidth()), 40);
  w.addSpacer(3);
  const det = [];
  if (today.bedtime) det.push("отбой " + today.bedtime);
  if (today.deepMin != null) det.push("глубокий " + Math.floor(today.deepMin / 60) + ":" + pad(today.deepMin % 60));
  if (today.remMin != null) det.push("REM " + Math.floor(today.remMin / 60) + ":" + pad(today.remMin % 60));
  if (today.tempDev != null && Math.abs(today.tempDev) >= 0.5) det.push("t° " + (today.tempDev > 0 ? "+" : "") + today.tempDev.toFixed(1));
  txt(w, det.length ? det.join(" · ") : "сон за 7 ночей · пунктир — цель " + (s.sleepGoalMin / 60).toFixed(1).replace(".0", "") + " ч", 9, C.soft);

  // Обновляем картинку часто не нужно: данные приходят только из команды.
  // Просим iOS перерисовать через 15 мин; после запусков команды (9:00, 13:00, 21:00)
  // виджет подхватит новые данные при ближайшей перерисовке.
  w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
  return w;
}

async function menu() {
  while (true) {
    const a = new Alert();
    a.title = "BodyWidget v2.12";
    let g = "нет файла";
    try {
      await ensureGoogle();
      const snapshot = googleDays();
      if (snapshot) g = "от " + snapshot.generatedAt + " (" + snapshot.via + ")";
      else if (!Keychain.contains(GIST_KEY)) g = "нет ссылки на gist";
    } catch (_) {}
    a.message = "Google Health: " + g + "\nApple Health: шорткат Health";
    ["Предпросмотр", "Цели: шаги и сон", "Тестовые данные (без Health)", "Очистить историю"].forEach(x => a.addAction(x));
    a.addCancelAction("Готово");
    const n = await a.presentSheet();
    if (n < 0) return;
    if (n === 0) { await ensureGoogle(); await render().presentMedium(); }
    if (n === 1) {
      const s = settings();
      const g = new Alert();
      g.title = "Цели";
      g.addTextField("Шаги в день", String(s.stepsGoal));
      g.addTextField("Сон, часов", String(s.sleepGoalMin / 60));
      g.addAction("Сохранить");
      g.addCancelAction("Отмена");
      if (await g.presentAlert() === 0) {
        const steps = num(g.textFieldValue(0)), sleep = num(g.textFieldValue(1));
        writeJSON(settingsPath, {
          stepsGoal: steps > 0 ? Math.round(steps) : s.stepsGoal,
          sleepGoalMin: sleep > 0 && sleep < 14 ? Math.round(sleep * 60) : s.sleepGoalMin
        });
      }
    }
    if (n === 2) {
      const r = ingest({ steps: "6 420 шаг", sleepMin: 412, restingHR: "57 уд/мин" }, true);
      const m = new Alert(); m.title = "Тест"; m.message = r; m.addAction("OK"); await m.presentAlert();
    }
    if (n === 3) {
      const c = new Alert(); c.title = "Удалить историю?"; c.addDestructiveAction("Удалить"); c.addCancelAction("Отмена");
      if (await c.presentAlert() === 0) {
        writeJSON(dataPath, {});
        writeJSON(appleHRPath, {});
      }
    }
  }
}

// Файл Google Health из iCloud: дожидаемся загрузки до отрисовки
// Ссылка на секретный gist хранится в Keychain телефона (не в публичном репозитории).
const GIST_KEY = "bodywidget-gist";
async function ensureGoogle() {
  try {
    if (Keychain.contains(GIST_KEY)) {
      const r = new Request(Keychain.get(GIST_KEY) + "?t=" + Date.now());
      r.timeoutInterval = 10;
      const j = await r.loadJSON();
      const ts = snapshotTime(j);
      if (ts && ts >= snapshotTime(readJSON(googlePath, null))) writeJSON(googlePath, j);
    }
  } catch (_) {}
  try {
    const ic = FileManager.iCloud();
    const p = ic.joinPath(ic.documentsDirectory(), "BodyWidget-google.json");
    if (ic.fileExists(p)) await ic.downloadFileFromiCloud(p);
  } catch (_) {}
}

if (config.runsInWidget) {
  await ensureGoogle();
  Script.setWidget(render());
} else if (args.shortcutParameter != null) {
  Script.setShortcutOutput(ingest(args.shortcutParameter));
} else if (config.runsInApp) {
  await menu();
}
Script.complete();
