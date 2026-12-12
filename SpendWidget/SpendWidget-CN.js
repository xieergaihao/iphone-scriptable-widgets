// SpendWidget CN — версия для расходов в Китае: юани, только Alipay.
// Итоги в CNY, уведомления Alipay считаются расходом, WeChat Pay игнорируется.
// Возвраты («退款提醒») попадают на проверку, расходом не считаются.
const VERSION = "1.15.0";
const FOLDER = "SpendWidget-data-v1";
const MAX_TEXT = 8192;
const DUPLICATE_WINDOW_MS = 120000;

const DECIMALS = {
  HKD: 2, CNY: 2, JPY: 0, USD: 2,
  EUR: 2, GBP: 2, SGD: 2, THB: 2,
  AUD: 2, NZD: 2, KRW: 0, VND: 0
};

const CATEGORIES = [
  "Еда", "Транспорт", "Поездки",
  "Здоровье", "Покупки", "Услуги",
  "Без категории"
];

const COLORS = {
  bg: new Color("101922"),
  card: new Color("1D2B38"),
  text: new Color("F3F7FB"),
  soft: new Color("A6B9CA"),
  mint: new Color("66DFCA"),
  warning: new Color("FFC17A")
};

const FX_URL =
  "https://api.frankfurter.dev/v1/latest?base=";

// Настройки хранятся в папке данных и не затираются Updater'ом.
// base — валюта итогов; alipay / wechat — что делать с их уведомлениями.
const SETTINGS_DEFAULT = {
  base: "CNY",
  alipay: "parse",
  wechat: "ignore"
};
const BASES = ["HKD", "CNY"];
const PAY_MODES = ["parse", "ignore", "review"];
let _settings = null;

let _store = null;
let _merchantMap = null;

// ===== UTILS =====

function pad(n) {
  return String(n).padStart(2, "0");
}

function localDay(d) {
  return d.getFullYear() + "-" +
    pad(d.getMonth() + 1) + "-" +
    pad(d.getDate());
}

function validDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, day] = s.split("-").map(Number);
  return localDay(new Date(y, m - 1, day, 12)) === s;
}

function normalize(s) {
  return String(s == null ? "" : s)
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, "")
    .replace(/\u00a0|\u202f/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function merchantKey(s) {
  return normalize(s)
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function sourceName(s) {
  const n = normalize(s).toLowerCase();

  if (/^(mox|mox bank)$/.test(n))
    return "Mox";

  if (/^(sc|sc mobile|standard chartered|standard chartered bank)$/.test(n))
    return "SC";

  if (/^(octopus|八達通|八达通)$/.test(n))
    return "Octopus";

  if (/^(alipay|alipay china|alipay hk|支付宝|支付寶)$/.test(n))
    return "Alipay";

  if (/^(wechat|wechat pay|weixin|微信|微信支付)$/.test(n))
    return "WeChat";

  if (/^(payme|payme by hsbc|payme from hsbc)$/.test(n))
    return "PayMe";

  if (/^(wallet|apple wallet|apple pay|transaction)$/.test(n))
    return "Wallet";

  return "Unknown";
}

function currencyCode(s) {
  const n = String(s || "")
    .toUpperCase()
    .replace(/\s/g, "");

  if (n === "HK$") return "HKD";
  if (["RMB", "CN¥", "CN￥"].includes(n))
    return "CNY";
  if (["JP¥", "JP￥"].includes(n))
    return "JPY";

  return Object.prototype.hasOwnProperty.call(
    DECIMALS, n
  ) ? n : null;
}

function parseMinor(value, currency, manual = false) {
  const scale = DECIMALS[currency];
  if (scale == null)
    throw new Error("Неизвестная валюта");

  let s = String(value).trim();

  if (manual) {
    s = s.replace(/[ \u00a0\u202f]/g, "");
    if (/^\d+,\d{1,2}$/.test(s))
      s = s.replace(",", ".");
  }

  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(s))
    throw new Error("Неверный формат суммы");

  const parts = s.replace(/,/g, "").split(".");
  const whole = Number(parts[0]);
  const fraction = parts[1] || "";

  if (fraction.length > scale &&
      Number(fraction) !== 0)
    throw new Error("Слишком много знаков после запятой");

  const factor = 10 ** scale;
  const minor = whole * factor +
    Number(
      (fraction.slice(0, scale) + "00")
        .slice(0, scale) || 0
    );

  if (!Number.isSafeInteger(minor) ||
      minor <= 0 ||
      minor > 1000000000000)
    throw new Error("Недопустимая сумма");

  return minor;
}

function formatMoney(minor, currency) {
  const dp = DECIMALS[currency] || 0;
  const factor = 10 ** dp;
  const sign = minor < 0 ? "−" : "";
  const n = Math.abs(minor);

  const whole = Math.floor(n / factor)
    .toLocaleString("en-US");

  const fraction = dp && n % factor
    ? "." + String(n % factor).padStart(dp, "0")
    : "";

  return sign + whole + fraction + " " + currency;
}

function shortHKD(n) {
  return (BASE() === "CNY" ? "¥ " : "HK$ ") +
    n.toLocaleString(
      "en-HK", { maximumFractionDigits: 0 }
    );
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function review(reason) {
  return { status: "review", reason };
}

// ===== STORAGE =====

function store() {
  if (_store) return _store;

  const fm = FileManager.local();
  const root = fm.joinPath(
    fm.documentsDirectory(), FOLDER
  );

  if (!fm.fileExists(root))
    fm.createDirectory(root, true);

  _store = { fm, root };
  return _store;
}

function dayDirectory(day) {
  if (!validDay(day))
    throw new Error("Неверная дата");

  const s = store();
  return s.fm.joinPath(s.root, day);
}

function atomicWrite(path, obj) {
  const fm = store().fm;
  const tmp = path + "." + UUID.string() + ".tmp";

  fm.writeString(tmp, JSON.stringify(obj, null, 2));

  // FileManager.move не заменяет существующий файл. Сохраняем предыдущую
  // версию до успешной установки новой, чтобы при ошибке не потерять правку.
  const previous = path + ".previous";
  if (fm.fileExists(previous)) {
    if (fm.fileExists(path)) fm.remove(previous);
    else fm.move(previous, path);
  }
  const replacing = fm.fileExists(path);
  if (replacing) fm.move(path, previous);
  try {
    fm.move(tmp, path);
  } catch (error) {
    if (replacing && !fm.fileExists(path)) fm.move(previous, path);
    throw error;
  }
  if (replacing) fm.remove(previous);
}

// Убирает временные файлы, оставшиеся от сбоев записи.
function cleanupTmp() {
  try {
    const s = store();
    for (const name of s.fm.listContents(s.root)) {
      if (/\.tmp$/.test(name))
        s.fm.remove(s.fm.joinPath(s.root, name));
    }
  } catch (_) {}
}

function saveEvent(e) {
  const fm = store().fm;
  const dir = dayDirectory(e.day);

  if (!fm.fileExists(dir))
    fm.createDirectory(dir, true);

  atomicWrite(
    fm.joinPath(dir, e.id + ".event.json"), e
  );
}

function overridePath(e) {
  return store().fm.joinPath(
    dayDirectory(e.day),
    e.id + ".override.json"
  );
}

function saveOverride(e, patch) {
  const fm = store().fm;
  const path = overridePath(e);

  const existing = fm.fileExists(path) ? path : path + ".previous";
  const old = fm.fileExists(existing)
    ? JSON.parse(fm.readString(existing))
    : {};

  atomicWrite(path, {
    ...old,
    ...patch,
    editedAt: new Date().toISOString()
  });
}

function validEvent(e, day) {
  if (!e ||
      e.schema !== 1 ||
      e.day !== day ||
      !/^[A-Za-z0-9-]+$/.test(e.id || "") ||
      typeof e.receivedAt !== "string" ||
      typeof e.raw !== "string" ||
      typeof e.source !== "string" ||
      (e.duplicateKey != null && typeof e.duplicateKey !== "string") ||
      !Number.isFinite(new Date(e.receivedAt).getTime()) ||
      !["expense", "refund", "review", "ignored"]
        .includes(e.status))
    return false;

  if (["expense", "refund"].includes(e.status)) {
    return DECIMALS[e.currency] != null &&
      Number.isSafeInteger(e.amountMinor) &&
      e.amountMinor > 0 &&
      typeof e.merchant === "string" &&
      e.merchant.trim().length > 0;
  }

  return true;
}

function dedupeKey(e) {
  return e.duplicateKey || [
    e.source,
    e.currency,
    e.amountMinor,
    merchantKey(e.merchant)
  ].join("|");
}

const RETRY_WINDOW_MS = 10000;
const TRANSIT_MERCHANTS = new Set(["train", "bus", "mtr", "tram", "light rail", "ferry"]);
const GENERIC_MERCHANTS = new Set([
  "", "wallet", "apple pay", "octopus", "transport", "alipay", "wechat", "wechat pay", "payme",
  "mox", "sc", "unknown", "支付宝", "支付寶", "微信支付", "八達通", "八达通"
]);

// Все метки вычисляются на копиях. В журнале можно подтвердить даже
// автоматически исключённый повтор, не меняя исходное уведомление.
function flagDuplicate(e, first, why, review) {
  e.duplicateOf = first.id;
  e.duplicateReason = why;
  e.status = review ? "review" : "ignored";
  const what = review ? "Возможный повтор" : "Повтор уведомления";
  e.reason = what + " (" + first.source + ", " + first.day + "). " +
    "Если это отдельная покупка, подтверди её в журнале.";
}

function resolveDuplicates(events) {
  const ids = new Set();
  const sorted = events.map(e => ({ ...e }))
    .sort((a, b) =>
      Date.parse(a.receivedAt) - Date.parse(b.receivedAt) ||
      a.id.localeCompare(b.id)
    )
    .filter(e => {
      // Файлы-копии одного UUID представляют одну и ту же запись.
      if (ids.has(e.id)) return false;
      ids.add(e.id);
      return true;
    });

  const transactions = new Map();
  const texts = new Map();
  const groups = new Map();
  const octopus = new Map();

  for (const e of sorted) {
    if (e.origin !== "notification") continue;
    const time = Date.parse(e.receivedAt);
    const tx = e.transactionId;
    // Ключ исходной покупки сохраняется и при ручной правке или возврате.
    const key = e.duplicateKey || (e.status === "expense" ? dedupeKey(e) : null);
    const parts = key ? key.split("|") : [];
    // Wallet и Octopus присылают «MTR» и «Train» для одной поездки.
    let merchant = parts[3] || "";
    if (e.source === "Octopus" && /^(train|mtr|港鐵|港铁)$/.test(merchant)) merchant = "mtr";
    const match = [parts[1], parts[2], merchant].join("|");
    const placeholder = GENERIC_MERCHANTS.has(merchant);
    const generic = placeholder || TRANSIT_MERCHANTS.has(merchant);

    // Идентификатор банка не сопоставляем с идентификатором другой системы.
    // Возврат или неразобранное уведомление не приравниваем к покупке.
    if (tx && key) {
      const ref = JSON.stringify([e.source, tx]);
      const prior = transactions.get(ref);
      if (!prior) transactions.set(ref, { event: e, match });
      else if (!e.confirmed && e.status === "expense") {
        flagDuplicate(e, prior.event, "transactionId", match !== prior.match);
        continue;
      }
    }

    // Уведомление с обрезанным или скрытым текстом не идентифицирует платёж.
    const raw = normalize(e.raw);
    if (raw && raw.length < MAX_TEXT && !raw.startsWith("[") &&
        (key || e.status === "review")) {
      const signature = JSON.stringify([e.source, key, raw]);
      const prior = texts.get(signature);
      const distinct = prior && tx && prior.event.transactionId && tx !== prior.event.transactionId;
      const sameTx = prior && tx && tx === prior.event.transactionId;
      if (prior && !distinct && !e.confirmed &&
          (sameTx || (!generic && time - prior.time <= RETRY_WINDOW_MS))) {
        flagDuplicate(e, prior.event, sameTx ? "transactionId" : "retry", false);
        continue;
      }
      texts.set(signature, { event: e, time });
    }

    if (!key) continue;
    // Если вместо магазина подставлено название сервиса, совпадения
    // суммы недостаточно. Для поездок с одинаковой меткой нужна проверка.
    if (placeholder && !raw) continue;
    let groupKey = placeholder ? JSON.stringify([key, raw]) : match;
    // При пустом поле merchant Wallet подставляет Transport. Проверяем
    // его рядом с конкретной поездкой, не объединяя автобус с поездом.
    if (e.source === "Octopus" && (merchant === "transport" || TRANSIT_MERCHANTS.has(merchant))) {
      const fare = parts[1] + "|" + parts[2];
      const lastRide = octopus.get(fare);
      if (lastRide && time - lastRide.time <= DUPLICATE_WINDOW_MS &&
          (merchant === "transport" || lastRide.merchant === "transport" || lastRide.merchant === merchant))
        groupKey = lastRide.groupKey;
      else octopus.set(fare, { time, merchant, groupKey });
    }
    let group = groups.get(groupKey);
    const otherId = group && group.ids.get(e.source);
    if (!group || time - group.time > DUPLICATE_WINDOW_MS ||
        (tx && otherId && tx !== otherId) || (e.confirmed && e.status === "expense")) {
      group = { first: e, time, ids: new Map(), pending: false };
      groups.set(groupKey, group);
    } else if (!e.confirmed && e.status === "expense") {
      const why = group.first.source === e.source ? "sameSource" : "crossSource";
      const extra = group.pending && !generic;
      flagDuplicate(e, group.first, extra ? "additional" : why, !extra);
      group.pending = true;
    }
    if (tx) group.ids.set(e.source, tx);
  }

  return sorted;
}

function loadMonth(day, includeArchive = false) {
  const s = store();
  const month = day.slice(0, 7);

  const [y, m] = month.split("-").map(Number);
  const previous = localDay(new Date(y, m - 1, 0, 12));

  const dirs = s.fm.listContents(s.root)
    .filter(n =>
      validDay(n) &&
      (n.slice(0, 7) === month || n === previous)
    );

  const events = [];
  const errors = [];

  for (const d of dirs) {
    const dir = s.fm.joinPath(s.root, d);
    if (!s.fm.isDirectory(dir)) continue;

    for (const name of s.fm.listContents(dir)
      .filter(n => n.endsWith(".event.json"))) {
      try {
        let e = JSON.parse(
          s.fm.readString(s.fm.joinPath(dir, name))
        );

        if (!validEvent(e, d))
          throw new Error("Неверная запись");

        if (e.origin === "notification" && e.status === "expense" && !e.duplicateKey)
          e.duplicateKey = dedupeKey(e);

        const file = overridePath(e);
        const op = s.fm.fileExists(file) ? file : file + ".previous";

        if (s.fm.fileExists(op)) {
          const edit = JSON.parse(s.fm.readString(op));

          for (const k of [
            "status", "amountMinor", "currency",
            "merchant", "reason", "confirmed", "editedAt", "matchedExpense"
          ]) {
            if (Object.prototype.hasOwnProperty.call(edit, k))
              e[k] = edit[k];
          }
        }

        if (!validEvent(e, d))
          throw new Error("Неверная правка");

        // Старые файлы не переписываем. В журнале и новом экспорте скрываем
        // и те коды, которые прежняя версия считала обычным сообщением банка.
        const securityCode = hasSecurityCode(e.raw);
        if (securityCode) e.raw = "[Код подтверждения скрыт]";
        if (e.origin === "notification" && e.status === "review" &&
            !e.confirmed && !e.amountMinor && e.raw.length < MAX_TEXT) {
          const raw = normalize(e.raw);
          const noise = bankMovement(e.source, raw) || (securityCode ? "Код подтверждения" :
            isEmptyNotice(raw) ? "Нет текста покупки" : serviceNotice(e.source, raw));
          if (noise || declinedPayment(e.raw)) {
            e.status = "ignored";
            e.reason = noise || "Платёж отклонён";
          }
        }
        events.push(e);
      } catch (_) {
        errors.push(d + "/" + name);
      }
    }
  }

  const archived = includeArchive ? null : archiveKeys();
  return {
    events: resolveDuplicates(events)
      .filter(e => e.day.slice(0, 7) === month)
      .filter(e => !archived || !archived.has(eventKey(e)) || !canArchive(e)),
    errors
  };
}

function loadPeriods(day) {
  const d = new Date(day + "T12:00:00");
  const prev = localDay(
    new Date(d.getFullYear(), d.getMonth(),
      d.getDate() - 6, 12)
  );

  const months = [day.slice(0, 7)];

  if (prev.slice(0, 7) !== months[0])
    months.push(prev.slice(0, 7));

  const all = months.map(m => loadMonth(m + "-01"));

  return {
    events: all.flatMap(x => x.events),
    errors: all.flatMap(x => x.errors)
  };
}

// ===== SETTINGS =====

function settingsPath() {
  const s = store();
  return s.fm.joinPath(s.root, "settings-v1.json");
}

function settings() {
  if (_settings) return _settings;

  let v = {};
  try {
    const fm = store().fm;
    if (fm.fileExists(settingsPath()))
      v = JSON.parse(fm.readString(settingsPath())) || {};
  } catch (_) {}

  _settings = {
    base: BASES.includes(v.base)
      ? v.base : SETTINGS_DEFAULT.base,
    alipay: PAY_MODES.includes(v.alipay)
      ? v.alipay : SETTINGS_DEFAULT.alipay,
    wechat: PAY_MODES.includes(v.wechat)
      ? v.wechat : SETTINGS_DEFAULT.wechat
  };
  return _settings;
}

function saveSettings(patch) {
  const next = { ...settings(), ...patch };
  atomicWrite(settingsPath(), next);
  _settings = null;
  return settings();
}

function BASE() {
  return settings().base;
}

// ===== MERCHANT DATABASE =====

function categoryMapPath() {
  const s = store();
  return s.fm.joinPath(
    s.root, "merchant-categories-v1.json"
  );
}

function merchantCategories() {
  if (_merchantMap !== null)
    return _merchantMap;

  const fm = store().fm;
  const path = categoryMapPath();

  try {
    const obj = fm.fileExists(path)
      ? JSON.parse(fm.readString(path))
      : {};

    _merchantMap =
      obj && typeof obj === "object" &&
      !Array.isArray(obj) ? obj : {};
  } catch (_) {
    // Не перезаписываем битый файл пустой картой:
    // сохраняем копию, чтобы не потерять выученные категории.
    try {
      if (fm.fileExists(path))
        fm.writeString(
          path + ".broken-" + Date.now(),
          fm.readString(path)
        );
    } catch (_) {}
    _merchantMap = {};
  }

  return _merchantMap;
}

function teachMerchant(merchant, category) {
  if (!CATEGORIES.includes(category))
    throw new Error("Неизвестная категория");

  const key = merchantKey(merchant);
  if (!key)
    throw new Error("Нет названия магазина");

  const map = merchantCategories();
  map[key] = category;

  atomicWrite(categoryMapPath(), map);
}

const CATEGORY_RULES = [
  {
    category: "Транспорт",
    regex: /train|\bmtr\b|metro|subway|rail|\bbus\b|ferry|tram|taxi|uber trip|uber ride|didi|grab ride|shinkansen|jr west|octopus fare|transport|toll|地铁|地鐵|高铁|高鐵|铁路|鐵路|滴滴|高德打车|打车|出租车|出租車|巴士|港鐵|港铁|电车|電車|交通|新幹線|電鉄|電鐵/
  },
  {
    category: "Поездки",
    regex: /hotel|hostel|booking com|trip com|airbnb|airline|flight|agoda|旅馆|旅館|酒店|旅店|民宿/
  },
  {
    category: "Здоровье",
    regex: /pharmacy|hospital|clinic|doctor|watsons|mannings|health|屈臣氏|萬寧|万宁|药房|藥房|医院|醫院/
  },
  {
    category: "Еда",
    regex: /mcdonald|\bkfc\b|starbucks|coffee|cafe|café|restaurant|food|dining|tea house|heytea|sushi|pizza|burger|bakery|餐厅|餐廳|咖啡|茶饮|茶飲|美团外卖|美團外賣|美团|美團|饿了么|餓了麼|餐饮|餐飲|foodpanda|deliveroo|genki|shake shack|jollibee|mos burger|yoshinoya|sukiya|matsuya|saizeriya|haidilao|海底捞|海底撈|喜茶|奈雪|瑞幸|luckin|coco ichibanya|ichiran|一蘭|一兰|一風堂|一风堂|鼎泰豐|鼎泰丰|大家樂|大家乐|大快活|美心|太興|太兴|譚仔|谭仔|茶餐廳|茶餐厅|麥當勞|麦当劳|肯德基|必勝客|必胜客|壽司|寿司|拉麵|拉面|飯店|饭店|麵包|面包|麵店|面店|飲食|饮食|奶茶|外卖|外賣|甜品|冰淇淋|\bpret\b|\bdomino\b|\bpizza hut\b/
  },
  {
    category: "Еда",
    regex: /supermarket|grocery|wellcome|park n shop|parknshop|aeon|7 eleven|seven eleven|familymart|lawson|circle k|ok convenience|don don donki|donki|city super|citysuper|market place|marketplace by jasons|百佳|惠康|永旺|便利店|全家|罗森|羅森|全聯|全联|盒马|盒馬|山姆|华润万家|華潤萬家|沃尔玛|沃爾瑪|大润发|大潤發|永辉|永輝|超市|生鲜|生鮮|食品店|零食|杂货|雜貨|\bcostco\b|\bcarrefour\b|\btesco\b|\baldi\b|\blidl\b/
  },
  {
    category: "Покупки",
    regex: /amazon|taobao|淘宝|淘寶|京东|京東|jd com|pinduoduo|拼多多|aliexpress|ikea|uniqlo|zara|shop|store|mall|mercari|carousell|shopee|lazada|muji|無印良品|无印良品/
  },
  {
    category: "Услуги",
    regex: /subscription|netflix|spotify|icloud|apple com bill|google one|chatgpt|openai|youtube premium|adobe|会员|會員|订阅|訂閱/
  }
];

function categoryOf(merchant) {
  const n = merchantKey(merchant);

  if (!n) return "Без категории";

  const taught = merchantCategories()[n];
  if (CATEGORIES.includes(taught))
    return taught;

  for (const rule of CATEGORY_RULES) {
    if (rule.regex.test(n))
      return rule.category;
  }

  return "Без категории";
}

// ===== NOTIFICATION PARSER =====

function textValue(x) {
  if (x == null) return "";
  if (typeof x === "string") return x;

  if (Array.isArray(x))
    return x.map(textValue).filter(Boolean).join("\n");

  if (typeof x === "object") {
    const parts = [];

    for (const keys of [
      ["title", "Title"],
      ["subtitle", "Subtitle"],
      ["message", "Message", "body", "Body",
       "text", "Text"]
    ]) {
      const key = keys.find(k => x[k] != null);
      if (key) parts.push(textValue(x[key]));
    }

    if (parts.length) return parts.join("\n");

    const key = ["notification", "Notification"]
      .find(k => x[k] != null);

    if (key) return textValue(x[key]);

    return JSON.stringify(x);
  }

  return String(x);
}

function unpackInput(value) {
  let v = value;

  if (typeof v === "string" &&
      /^\s*[\[{]/.test(v)) {
    try {
      v = JSON.parse(v);
    } catch (_) {}
  }

  let source = "Unknown";
  let raw = "";
  let transactionId;

  if (v && typeof v === "object" &&
      !Array.isArray(v)) {
    const app = v.source || v.Source ||
      v.app || v.App || "";

    source = sourceName(
      typeof app === "object"
        ? app.name || app.displayName || ""
        : app
    );

    // id / notificationId относятся к уведомлению, originalTransactionId
    // у возврата может относиться к исходной покупке. Их не используем.
    const id = v.transactionId ?? v.transactionID ?? v.transaction_id ??
      v.TransactionId ?? v.TransactionID;
    if (typeof id === "string" || (Number.isSafeInteger(id) && id > 0)) {
      const key = String(id).trim();
      if (key.length <= 256 && !/[\u0000-\u001f\u007f]/.test(key) &&
          !/^(?:0*|none|null|undefined|unknown|n\/a|-)$/i.test(key))
        transactionId = key;
    }

    // Автоматизация «Транзакция» из Wallet передаёт готовые поля:
    // amount, merchant, card. Тогда текст разбирать не нужно.
    const amount = v.amount ?? v.Amount;
    // Ключ amount есть, но пустой — это касание Octopus на входе в метро
    // (сумма списывается на выходе). Тоже структурный путь: ingest его пропустит.
    const hasAmountKey = "amount" in v || "Amount" in v;
    const detail = textValue({
      title: v.title ?? v.Title, subtitle: v.subtitle ?? v.Subtitle,
      message: v.message ?? v.Message ?? v.body ?? v.Body ?? v.text ?? v.Text ?? ""
    });
    if (hasAmountKey && (String(amount ?? "").trim() || !normalize(detail))) {
      const merchant = normalize(textValue(v.merchant ?? v.Merchant ?? ""));
      const card = normalize(textValue(v.card ?? v.Card ?? ""));
      if (source === "Unknown" || source === "Wallet")
        source = /octopus|八達通|八达通/i.test(card) ? "Octopus" : "Wallet";
      const currency = normalize(textValue(v.currency ?? v.Currency ?? ""));
      const rawText = [card, amount == null ? "" : String(amount), currency, merchant, detail]
        .filter(Boolean).join(" · ");
      return {
        source, transactionId,
        raw: rawText.slice(0, MAX_TEXT),
        tooLong: rawText.length > MAX_TEXT,
        structured: {
          amount: amount == null ? "" : String(amount),
          currency,
          merchant
        }
      };
    }

    // textValue для пустого словаря иначе оставит JSON с одним именем приложения.
    const onlyMetadata = Object.keys(v).every(k =>
      /^(?:source|app|id|date|timestamp|notificationId|bundleIdentifier)$/i.test(k));
    raw = onlyMetadata ? "" : textValue(v);
  } else {
    raw = textValue(v);
  }

  const lines = raw.replace(/\r\n?/g, "\n")
    .split("\n");

  const first = sourceName(lines[0]);

  if (first !== "Unknown") {
    if (source === "Unknown") source = first;
    lines.shift();
    raw = lines.join("\n");
  }

  // Уведомление Alipay без явного источника: «交易提醒 / 退款提醒 … 一笔 X 元».
  if (source === "Unknown" && /(交易提醒|退款提醒|一笔\s*[0-9][0-9,.]*\s*元)/.test(raw))
    source = "Alipay";

  return {
    source, transactionId,
    raw: raw.slice(0, MAX_TEXT),
    tooLong: raw.length > MAX_TEXT
  };
}

const WALLET_SYMBOLS = new Map([
  ["US$", "USD"], ["S$", "SGD"], ["A$", "AUD"], ["NZ$", "NZD"],
  ["€", "EUR"], ["£", "GBP"], ["₩", "KRW"], ["฿", "THB"], ["₫", "VND"]
]);

function walletCurrency(label, hint) {
  const code = normalize(label).toUpperCase();
  if (/^[¥￥]$/.test(code))
    return hint === "JPY" ? "JPY" : "CNY";
  if (code === "$")
    return ["USD", "AUD", "SGD", "NZD"].includes(hint) ? hint : "HKD";
  return currencyCode(code) || WALLET_SYMBOLS.get(code);
}

function parseWalletAmount(st) {
  const raw = normalize(st.amount).toUpperCase();
  const zero = { status: "ignored", reason: "Нулевая сумма", emptyAmount: true };
  if (!raw) return zero;
  if (/[-−–()]/.test(raw))
    return review("Wallet: возврат или пополнение");

  // Валюта может стоять до или после суммы. Разбираем поле целиком,
  // чтобы не превратить «-HK$12» или «12.34.56» в положительный расход.
  const m = raw.match(/^([^\d\s.,]*) *(\d(?:[\d., ]*\d)?) *([^\d\s.,]*)$/);
  if (!m || (m[1] && m[3]))
    return review("Wallet: неверный формат суммы");
  const label = m[1] || m[3];
  const declared = walletCurrency(st.currency);
  const inline = walletCurrency(label, declared);
  if ((normalize(st.currency) && !declared) || (label && !inline) ||
      (declared && inline && declared !== inline))
    return review("Wallet: неизвестная валюта или несовпадение валют");
  const currency = declared || inline || "HKD";

  // 1 234,56 / 1.234,56 / 1,234.56. Не округляем лишние знаки.
  let value = m[2];
  if (/^\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?$/.test(value))
    value = value.replace(/ /g, "");
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(value))
    value = value.replace(/\./g, "");
  if (/^\d+,\d{1,2}$/.test(value))
    value = value.replace(",", ".");
  if (/^0+(?:\.0{1,2})?$/.test(value)) return zero;
  try {
    return { currency, amountMinor: parseMinor(value, currency) };
  } catch (e) {
    return review(e.message);
  }
}

function paymentFailed(raw) {
  return /\b(declined|failed|failure|cancelled|canceled|void(?:ed)?|unsuccessful|rejected|revers(?:ed|al)|not (?:successful|paid|completed))\b|失败|失敗|取消|撤销|撤銷|未成功|交易关闭|交易關閉|未完成|未付款|待支付/i.test(raw);
}

// Только однозначный отказ. Возврат, отмена, спорный статус или смешанное
// сообщение остаются на проверке: по ним уже могло быть списание.
function declinedPayment(raw) {
  if (/\b(refund(?:ed)?|reversal|reversed|chargeback|cashback|spent|paid|approved|successful(?:ly)?|completed|deposit|fee)\b|退款|退回|撤销|撤銷|成功|支出|消费了/i.test(raw))
    return false;
  return /(?:支付|交易|扣款|付款)(?:失败|失敗)/.test(raw) ||
    (/\b(?:payment|transaction|purchase|card|charge|authorization|authorisation)\b/i.test(raw) &&
     /\b(?:declined|failed|unsuccessful|rejected)\b/i.test(raw));
}

// Только распознанные переводы и вклады. Возвраты сверяются с покупками отдельно.
function bankMovement(source, raw) {
  // Просьба подтвердить платёж приходит до списания и может содержать сумму.
  // Оставляем её в журнале. Сообщения со вторым движением требуют проверки.
  if (source === "Mox" && raw.length < MAX_TEXT &&
      /^(?:💳\s*)?tap here to verify the payment of (?:[a-z]{3}|hk\$)\s*[\d,.]+ for your purchase at .{1,200} on \d{4}-\d\d-\d\d [\d:]+\s*[a-z]{0,5} with mox card ending \d{4}\.?(?: any doubt call [\d +()-]+(?: or contact us via mox app\.?)?)?$/i.test(raw) &&
      !/\b(?:spent|paid|sent|received|charged|debited|credited|transfer\w*|refund\w*|fee|approved|failed|reversal|completed)\b/i.test(raw))
    return "Запрос подтверждения платежа Mox";
  if (source !== "Mox" || /\b(?:spent|refund\w*|payment|fee|charged|purchase|reversal|paid|failed)\b/i.test(raw))
    return null;
  if (/^(?:💰\s*)?you have successfully placed (?:a |an )?\d+[- ](?:day|week|month|year)s? time deposit of (?:HKD|USD|CNY)\s*[\d,.]+(?: with(?:out)? auto-renewal)?[.]?(?: check your time deposit advice for details[.]?)?$/i.test(raw))
    return "Открытие вклада";
  if (/^(?:⌛️?|⏳)?\s*your \d+[- ](?:day|week|month|year)s? time deposit has matured\b/i.test(raw))
    return "Окончание срока вклада";
  if (/^(?:💸\s*)?you transferred (?:HKD|CNY|USD|HK\$)\s*[\d,.]+ to .{1,120} successfully[.!]?$/i.test(raw))
    return "Исходящий перевод Mox";
  if (/^💰\s*❤️?\s*.{1,100}? sent (?:HKD|CNY|USD|HK\$)\s*\d/i.test(raw) && !/\byou sent\b/i.test(raw))
    return "Входящий перевод Mox";
  return null;
}

function isEmptyWalletJSON(raw, source) {
  if (typeof raw !== "string" || !/^\s*\{/.test(raw) || raw.length >= MAX_TEXT) return false;
  let data;
  try { data = JSON.parse(raw); } catch (_) { return false; }
  const outer = normalize(source).toLowerCase();
  const inner = normalize(data.source).toLowerCase();
  if (!["", "unknown", "wallet", "octopus"].includes(outer) || (inner && inner !== "octopus")) return false;
  if (outer !== "octopus" && inner !== "octopus" && !("card" in data && "merchant" in data)) return false;
  return "amount" in data && Object.entries(data).every(([key, v]) =>
    (key === "source" && typeof v === "string") || v == null || (typeof v === "string" && !v.trim()));
}

function moxService(raw) {
  const s = normalize(raw).toLowerCase().replace(/[’‘]/g, "'");
  if (!s || s.length >= MAX_TEXT) return false;
  // Название акции и регистрация получателя сами по себе не означают движения денег.
  const promo = /^you can now use money safe\b/.test(s) ?
    s.replace(/\bprotection for your deposits\b/g, "protection")
      .replace(/\brestricted from all outward transactions\b/g, "restricted") : s;
  const rest = promo.replace(/\bdeposit mission\b/g, "mission")
    .replace(/\bearned (?:a |an |the )?bonus (?:interest )?rate\b/g, "bonus rate")
    .replace(/\bpayment (recipient|beneficiary|payee)\b/g, "$1")
    .replace(/\bpayment connect\b/g, "connect");
  if (/(?:[$€£¥￥]|\b(?:hkd|usd|cny|rmb|jpy|eur|gbp))\s*[\d.,]|\d\s*(?:hkd|usd|cny|rmb|jpy|eur|gbp|元)/.test(rest)) return false;
  if (/\b(?:inbound|outbound|incoming|outgoing|remittance|arrived|receiv\w*|transfer\w*|sent|send|remit\w*|credited|debit\w*|deduct\w*|spent|paid|payment|purchase\w*|charg\w*|fees?|commission\w*|refund\w*|revers\w*|withdraw\w*|deposit\w*|matur\w*|payout|balance|transaction\w*|top[ -]?up|income|repaid|repayment|rewarded|earned|disbursed|collected|settled)\b/.test(rest)) return false;
  if (/支出|转账|轉賬|收款|到账|到賬|退款|手续费|手續費|存款|списан|перевод|возврат|зачислен|комисси|вклад/.test(rest)) return false;
  return [
    /\b(?:change|update|reset|haven't changed|haven't updated|have not changed|have not updated)\b.{0,60}\bpasscode\b|\bpasscode\b.{0,60}\b(?:unchanged|changed|updated|change|update|reset)\b/,
    /\bmox invest\b.{0,60}\bmonthly (?:e-?)?statement\b.{0,60}\b(?:ready|available|issued)\b/,
    /^💳\s*tap here to (?:explore|discover|unlock|check out|enjoy|learn|find out|apply|upgrade)\b/,
    /\bupgrade\b.{0,100}\btap here\b|\btap here\b.{0,100}\bupgrade\b/,
    /\b(?:fake staff|phishing messages?)\b/,
    /\bfps\b.{0,120}\b(?:maintenance|will be unavailable|temporarily unavailable|suspended|interruption)\b|\b(?:maintenance|suspension)\b.{0,120}\bfps\b/,
    /\bmoney safe\b/,
    /\b(?:need additional|update|updated|review|verify|submit|upload|provide|renew)\b.{0,80}\b(?:profile|documents?)\b|\b(?:profile|documents?)\b.{0,80}\b(?:update|updated|expired|expiring|required|verified|submitted)\b/,
    /\b(?:choose|select|pick|switch|change|set|chosen|selected)\b.{0,80}\bcash ?back\b|\bcash ?back\b.{0,60}\b(?:choice|preference|selection)\b/,
    /\b(?:apply|offer|invited|unlock|eligible|get|enjoy|try|activate)\b.{0,80}\bmox credit\b|\bmox credit\b.{0,80}\b(?:offer|apply|tap here|invitation|eligible)\b/,
    /^(?:✅\s*)?your new (?:hkd|cny|usd) payee .{1,100} has been successfully created[.!]?$/,
    /\b(?:added|registered|registration of)\b.{0,70}\b(?:payee|beneficiary|recipient)\b|\b(?:payee|beneficiary|recipient)\b.{0,70}\b(?:added|registered|registration)\b/,
    /\bbonus (?:interest )?rate\b.{0,80}\bdeposit mission\b|\bdeposit mission\b.{0,80}\bbonus (?:interest )?rate\b/
  ].some(re => re.test(s));
}

function serviceNotice(source, raw) {
  if (isEmptyWalletJSON(raw, source)) return "Пустое событие Wallet";
  if (source === "Mox" && moxService(raw)) return "Служебное уведомление Mox";
  const money = /\b(?:payment|refund\w*|reversal|spent|paid|debited|charged|withdraw\w*|received|transfer\w*|transaction|purchase|top[ -]?up|deposit|balance)\b|支出|消费了|扣款|支付成功|付款|交易|退款|收款|转账|轉賬|到账|充值|余额|餘額|оплат|платёж|платеж|перевод|возврат|списан/i;
  if (/^(?:(?:your )?(?:(?:new|available|current) )?balance(?: is)?|余额|餘額|余額)\s*[:：]?\s*(?:HK\$|HKD|US\$|USD|CNY|RMB|[¥￥€£$])?\s*\d[\d.,]*(?:元)?[。!]?$/i.test(raw))
    return "Уведомление об остатке";
  if (money.test(raw)) return null;
  if (/^(?:(?:you )?(?:earned|won)\b.*\b(?:reward|coupon|cashback|voucher)\b|(?:get|claim|save)\b.*\b(?:off|cashback|reward|coupon|voucher)\b|(?:special|exclusive|limited.time) offer\b|(?:点击|立即|限时)?领(?:取)?.*(?:红包|优惠券)|消费满.*(?:享优惠|立减))/i.test(raw))
    return "Рекламное уведомление";
  // WeChat присылает и сообщения чатов. При любых цифрах или признаках
  // платежа сохраняем прежний разбор, в том числе режим «на проверку».
  if (source === "WeChat" && !/[\p{N}$¥￥€£元圆块钱款币支付消费收入红包转帳账費费]|HKD|CNY|RMB|USD|pay|money|credit|debit|card|сумм|ден[еь]г/iu.test(raw))
    return "Сообщение WeChat без признаков оплаты";
  return null;
}

function hasSecurityCode(raw) {
  return /\b(otp|one[- ]time (?:password|passcode|code)|verification code|security code|login code|sign[- ]?in code)\b|验证码|驗證碼|код подтверждения|одноразовый (?:код|пароль)/i.test(raw);
}

function isEmptyNotice(raw) {
  return !raw ||
      /^(?:new notification|notification|уведомление|новое уведомление|\[object object\]|\{\}|\[\]|ok)$/i
        .test(raw);
}

function parseNotification(input) {
  const raw = normalize(input.raw);

  // Сначала маскируем код, даже если в тексте есть «login» или «password».
  if (hasSecurityCode(raw)) {
    return {
      status: "ignored",
      reason: "Код подтверждения",
      redact: true
    };
  }

  if (input.tooLong)
    return review("Слишком длинное уведомление");

  if (isEmptyNotice(raw))
    return { status: "ignored", reason: "Нет текста покупки", emptyNotice: true };

  // Служебные уведомления банка без денег: вход в аккаунт, безопасность, пароль
  if (/\b(log ?in|sign[- ]?in|login attempt|new device|password|security alert|unusual activity|non-familiar location)\b|登入|登录|新设备|вход в/i.test(raw) &&
      !input.structured &&
      !/(HK\$|HKD|US\$|USD|CNY|RMB|[¥￥€£$])\s*[0-9]|\d\s*(?:元|HKD|USD|CNY)|refund|reversal|you spent|退款/i.test(raw)) {
    return { status: "ignored", reason: "Служебное уведомление банка" };
  }

  if (!input.structured) {
    const movement = bankMovement(input.source, raw);
    if (movement) return { status:"ignored", reason:movement };
    const notice = serviceNotice(input.source, raw);
    if (notice) return { status: "ignored", reason: notice, emptyNotice: true };
  }
  if (declinedPayment(raw))
    return { status: "ignored", reason: "Платёж отклонён" };

  // Alipay / WeChat Pay: режим задаётся в настройках.
  // По умолчанию Alipay исключён (оплата через Mox, не считаем дважды).
  if (input.source === "Alipay" || input.source === "WeChat") {
    const mode = input.source === "Alipay"
      ? settings().alipay
      : settings().wechat;

    if (mode === "ignore")
      return {
        status: "ignored",
        reason: input.source + " исключён в настройках"
      };

    if (mode === "review")
      return review(input.source + ": разбор выключен в настройках");

    return parseChinaPay(raw, input.source);
  }

  if (paymentFailed(raw))
    return review("Платёж не прошёл или отменён");

  // WALLET / готовые поля (сумма, магазин)
  if (input.structured) {
    const st = input.structured;
    const amount = parseWalletAmount(st);
    if (amount.status) return amount;
    const merchant = st.merchant ||
      (input.source === "Octopus" ? "Transport" : input.source);
    if (/top[ -]?up|add[ -]?value|增值|充值|refund|退款|chargeback/i.test(raw))
      return review("Пополнение или возврат Wallet");
    return {
      status: "expense",
      ...amount,
      merchant: merchant.slice(0, 240),
      reason: "Транзакция Wallet (" + input.source + ")"
    };
  }

  // PAYME: «You paid HK$50.00 to Shop» / «Payment of HK$50.00 to Shop»
  if (input.source === "PayMe") {
    if (/\b(received|sent you|refund(?:ed)?|top[ -]?up|added|cash ?out|withdraw)/i.test(raw))
      return review("PayMe: поступление, возврат или пополнение");
    const pm = raw.match(/(?:paid|payment of|spent|pay)\s*(?:HK\$|HKD)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*(?:to|at)\s+(.+?)(?=[.。!]|\s+on\s|$)/i);
    if (!pm) {
      if (/\bsent\b/i.test(raw))
        return review("PayMe: перевод человеку — проверь");
      return review("PayMe: неизвестный формат");
    }
    let amountMinor;
    try {
      amountMinor = parseMinor(pm[1], "HKD");
    } catch (e) {
      return review(e.message);
    }
    return {
      status: "expense",
      currency: "HKD",
      amountMinor,
      merchant: normalize(pm[2]).slice(0, 240),
      reason: "Распознано PayMe"
    };
  }

  // OCTOPUS
  if (input.source === "Octopus") {
    if (/\b(top[ -]?up|add[ -]?value|recharge|reload|deposit|refund(?:ed)?|reversal)\b|增值|充值|退款/i.test(raw)) {
      return review(
        "Пополнение или возврат Octopus: не расход"
      );
    }

    const re =
      /(?:HK\$|HKD)\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)\s+for\s+(Train|MTR|Bus|Ferry|Tram|Light Rail|Transport|[A-Za-z0-9][A-Za-z0-9&' -]{1,50}?)(?=\s+Your new balance|[.]|$)/gi;

    const hits = [...raw.matchAll(re)];

    if (hits.length !== 1) {
      // Одна сумма бывает и в рекламе. Принимаем только известный формат
      // «Octopus · HK$4.70 · MTR» или явное сообщение о списании.
      const sums = [...raw.matchAll(/(?:HK\$|HKD)\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)(?!\d|[,.]\d)/gi)]
        .filter(m => !/balance|餘額|余额/i.test(raw.slice(Math.max(0, m.index - 20), m.index)));
      const payment = /^(?:(?:Octopus|八達通|八达通)\s*·\s*|(?:you )?(?:paid|spent|deducted)\s+)(?:HK\$|HKD)\s*\d/i.test(raw);
      if (sums.length === 1 && payment) {
        try {
          const amountMinor = parseMinor(sums[0][1], "HKD");
          if (amountMinor > 0)
            return { status: "expense", currency: "HKD", amountMinor, merchant: "Transport", reason: "Octopus: сумма без описания" };
        } catch (_) {}
      }
      if (!sums.length && !/\d|paid|spent|payment|交易|支出/i.test(raw))
        return { status: "ignored", reason: "Octopus без суммы (вход в метро)" };
      return review(
        "Неизвестный формат платежа Octopus"
      );
    }

    let amountMinor;

    try {
      amountMinor = parseMinor(
        hits[0][1], "HKD"
      );
    } catch (e) {
      return review(e.message);
    }

    return {
      status: "expense",
      currency: "HKD",
      amountMinor,
      merchant: normalize(hits[0][2]).slice(0, 240),
      reason: "Octopus: покупка или поездка"
    };
  }

  // Standard Chartered пока только на проверку.
  if (input.source !== "Mox") {
    return review(
      input.source === "Unknown"
        ? "Не распознан источник уведомления"
        : "Формат " + input.source +
          " ещё не подтверждён"
    );
  }

  // MOX
  if (/\brefund(?:ed)?\b/i.test(raw)) {
    return review("Возврат или отмена Mox");
  }

  if ((raw.match(/\byou spent\b/gi) || []).length !== 1)
    return review(
      "Не найдено однозначное уведомление Mox"
    );

  const re =
    /\byou spent\s+(HKD|CNY|JPY|USD|EUR|GBP|SGD|THB|AUD|NZD|KRW|VND|HK\$|RMB|CN[¥￥]|JP[¥￥])\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s+at\s+(.+?)(?=,\s*earning\b|[.]\s*any doubt\b|$)/i;

  const m = raw.match(re);

  if (!m)
    return review(
      "Неизвестный формат Mox"
    );

  const currency = currencyCode(m[1]);
  let amountMinor;

  try {
    amountMinor = parseMinor(m[2], currency);
  } catch (e) {
    return review(e.message);
  }

  const merchant = m[3]
    .replace(/[.,; ]+$/, "")
    .trim();

  if (!merchant ||
      /(?:\.\.\.|…)/.test(m[3]))
    return review(
      "Название магазина отсутствует или обрезано"
    );

  // Не считаем пополнение Octopus покупкой.
  // Пополнение Octopus с Mox — не расход: поездки и покупки по Octopus
  // учитываются отдельно (автоматизация Wallet), иначе будет двойной счёт.
  if (/octopus|八達通|八达通|\btop[- ]?up\b|\badd[- ]?value\b/i.test(merchant)) {
    return {
      status: "ignored",
      reason: "Пополнение Octopus: траты по карте считаются отдельно"
    };
  }

  return {
    status: "expense",
    currency,
    amountMinor,
    merchant: merchant.slice(0, 240),
    reason: "Распознано Mox"
  };
}

// Уведомления Alipay / WeChat Pay в юанях:
// «你在XX消费了¥25.00», «向XX付款 ¥25.00», «微信支付 ¥25.00 商户：XX».
function parseChinaPay(raw, source) {
  if (paymentFailed(raw))
    return review(source + ": платёж не прошёл или отменён");
  if (/退款|收款(?![方人][:：])|收到|到账|转入|收入|领取|refund|received|top[ -]?up|充值/i.test(raw))
    return review(source + ": поступление, возврат или пополнение");

  const re = /(?:[¥￥]|CNY|RMB|人民币)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)|([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*元/gi;

  const amounts = new Set();
  // Alipay: «你有一笔15.48元的支出，点击领2元电费红包» — берём сумму списания,
  // рекламные «领2元红包» игнорируем.
  const main = raw.match(/一笔\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*元\s*的?\s*(?:支出|消费|付款|交易)/);
  if (!main && !/支出|消费了|(?:消费|付款|支付|扣款)成功|在.{1,40}消费\s*[¥￥\d]|向.{1,40}(?:付款|支付)|(?:付款给|支付给)|微信支付\s*[¥￥]\s*\d.*商[户家]|\b(?:paid|spent|payment successful)\b/i.test(raw))
    return review(source + ": нет признаков списания");
  if (main) amounts.add(main[1]);
  else for (const m of raw.matchAll(re)) {
    // Остаток («余额¥1,000») не считаем расходом.
    const before = raw.slice(Math.max(0, m.index - 20), m.index);
    if (/(?:余额|余額|餘額|balance)\s*(?:is|为|為)?\s*[:：]?\s*$/i.test(before)) continue;
    amounts.add(m[1] || m[2]);
  }

  if (amounts.size !== 1)
    return review(source + ": сумма не найдена или их несколько");

  let amountMinor;
  try {
    amountMinor = parseMinor([...amounts][0], "CNY");
  } catch (e) {
    return review(e.message);
  }

  let merchant = "";
  const patterns = [
    /(?:商户|商家|收款方|对方|收款人)[:：]\s*([^，,。;；¥￥\n]{1,40})/,
    /(?:向|付款给|支付给)\s*([^，,。¥￥\s][^，,。¥￥]{0,40}?)\s*(?:付款|支付|转账|，|,|。|[¥￥]|$)/,
    /在\s*([^，,。¥￥\s][^，,。¥￥]{0,40}?)\s*(?:消费|付款|支付|使用)/
  ];
  for (const p of patterns) {
    const m = raw.match(p);
    if (m && m[1].trim()) {
      merchant = m[1].trim();
      break;
    }
  }

  return {
    status: "expense",
    currency: "CNY",
    amountMinor,
    merchant: (merchant || source).slice(0, 240),
    reason: "Распознано " + source
  };
}

function createEvent(input, now) {
  const parsed = parseNotification(input);

  const e = {
    schema: 1,
    id: UUID.string(),
    receivedAt: now.toISOString(),
    day: localDay(now),
    utcOffsetMinutes: -now.getTimezoneOffset(),
    source: input.source,
    raw: parsed.redact
      ? "[Код подтверждения скрыт]"
      : input.tooLong ? "[Слишком длинное уведомление скрыто]" : input.raw,
    origin: "notification",
    confirmed: false,
    ...parsed
  };

  if (input.transactionId && !parsed.redact && !input.tooLong)
    e.transactionId = input.transactionId;

  if (e.status === "expense")
    e.duplicateKey = dedupeKey(e);

  return e;
}

function ingest(value) {
  const now = new Date();
  const input = unpackInput(value);

  // Пустой запуск автоматизации не засоряет журнал.
  if (!normalize(input.raw))
    return "Пусто: не записано";

  // Octopus в метро: на входе сумма 0, списание приходит на выходе.
  const e = createEvent(input, now);
  if (e.emptyAmount) return "Вход/нулевая сумма: не записано";
  if (e.emptyNotice) return "Не расход: " + e.reason;

  saveEvent(e);

  const data = loadMonth(e.day);
  const effective = data.events.find(
    x => x.id === e.id
  );

  if (!effective)
    throw new Error("Не удалось прочитать запись");

  if (effective.status === "expense") {
    return "Записано: " +
      formatMoney(
        effective.amountMinor,
        effective.currency
      ) + " · " + effective.merchant;
  }

  if (effective.status === "ignored")
    return "Не расход: " + effective.reason;

  return "На проверку: " + effective.reason;
}

// ===== EXCHANGE RATES =====

function fxPath() {
  const s = store();
  return s.fm.joinPath(
    s.root, "fx-" + BASE().toLowerCase() + ".json"
  );
}

function readFx() {
  try {
    const s = store();
    const path = fxPath();

    if (!s.fm.fileExists(path)) return null;

    const v = JSON.parse(s.fm.readString(path));

    if (!v ||
        !v.rates ||
        (v.base || "HKD") !== BASE() ||
        !Number.isFinite(v.fetchedAt) ||
        !Number.isFinite(v.rates.JPY) ||
        !Number.isFinite(v.rates.USD))
      return null;

    return v;
  } catch (_) {
    return null;
  }
}

async function updateFx(force = false) {
  const old = readFx();

  if (!force &&
      old &&
      Date.now() - old.fetchedAt < 86400000)
    return old;

  try {
    const base = BASE();
    const req = new Request(FX_URL + base);
    req.timeoutInterval = 8;

    const data = await req.loadJSON();

    if (!data ||
        data.base !== base ||
        !data.rates)
      throw new Error("Неверный ответ FX");

    const rates = { [base]: 1 };

    for (const [k, v] of Object.entries(data.rates)) {
      if (/^[A-Z]{3}$/.test(k) &&
          Number.isFinite(v) &&
          v > 0)
        rates[k] = v;
    }

    if (!rates.JPY || !rates.USD)
      throw new Error("Нет курсов JPY/USD");

    const result = {
      base,
      date: data.date,
      fetchedAt: Date.now(),
      rates
    };

    atomicWrite(fxPath(), result);
    return result;
  } catch (_) {
    return old;
  }
}

function hkdOf(e, fx) {
  const rate = e.currency === BASE()
    ? 1
    : fx && fx.rates &&
      fx.rates[e.currency];

  if (!rate || !Number.isFinite(rate))
    return null;

  return (
    e.amountMinor /
    (10 ** DECIMALS[e.currency]) /
    rate
  ) * (e.status === "refund" ? -1 : 1);
}

function hkdSummary(events, day, fx) {
  const d = new Date(day + "T12:00:00");

  const firstWeek = localDay(
    new Date(
      d.getFullYear(),
      d.getMonth(),
      d.getDate() - 6,
      12
    )
  );

  const firstMonth = day.slice(0, 7) + "-01";

  const sums = {
    today: 0,
    week: 0,
    month: 0
  };

  const counts = {
    today: 0,
    week: 0,
    month: 0
  };

  const missing = new Set();

  for (const e of events) {
    if (!["expense", "refund"].includes(e.status))
      continue;

    if (e.day > day) continue;

    const amount = hkdOf(e, fx);

    if (amount === null) {
      missing.add(e.currency);
      continue;
    }

    if (e.day === day) {
      sums.today += amount;
      counts.today++;
    }

    if (e.day >= firstWeek) {
      sums.week += amount;
      counts.week++;
    }

    if (e.day >= firstMonth) {
      sums.month += amount;
      counts.month++;
    }
  }

  return {
    sums,
    counts,
    missing: Array.from(missing)
  };
}

// ===== WIDGET UI =====

// Empty or unrecognised parameters show categories; OVERVIEW remains available.
function widgetMode(parameter) {
  return normalize(parameter).toUpperCase() === "OVERVIEW"
    ? "OVERVIEW"
    : "CATEGORIES";
}

function categoryRows(totals, topCount = 2) {
  const others = [
    "Покупки", "Транспорт", "Поездки",
    "Здоровье", "Услуги", "Без категории"
  ].map(name => [name, totals[name] || 0])
    .sort((a, b) => b[1] - a[1]);

  return [
    ["Еда", totals["Еда"] || 0],
    ...others.slice(0, topCount),
    ["Прочее", others.slice(topCount).reduce((sum, entry) => sum + entry[1], 0)]
  ];
}

function addText(parent, value, size, color, bold = false) {
  const t = parent.addText(String(value));

  t.font = bold
    ? Font.semiboldSystemFont(size)
    : Font.systemFont(size);

  t.textColor = color;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.65;

  return t;
}

function renderWidget(data, fx, mode = "CATEGORIES") {
  const day = localDay(new Date());
  const stats = hkdSummary(data.events, day, fx);

  const w = new ListWidget();
  w.backgroundColor = COLORS.bg;
  w.setPadding(10, 13, 9, 13);

  const scriptURL = URLScheme.forRunningScript();
  w.url = scriptURL;

  w.refreshAfterDate =
    new Date(Date.now() + 30 * 60000);

  const categories =
    mode === "CATEGORIES";

  const incomplete =
    stats.missing.length > 0 ||
    data.errors.length > 0;

  const reviewCount = data.events.filter(e =>
    e.status === "review" && e.day.slice(0, 7) === day.slice(0, 7)
  ).length;
  const reviewURL = scriptURL + (scriptURL.includes("?") ? "&" : "?") + "view=review";
  const screen = typeof Device === "undefined" ? { width: 390, height: 844 } : Device.screenSize();
  const contentWidth = Math.min(325, Math.floor(Math.min(screen.width, screen.height) * 0.85) - 26);
  const compact = incomplete || contentWidth < 300;

  // Заголовок и быстрый переход в очередь проверки
  const header = w.addStack();
  header.centerAlignContent();
  const icon = header.addImage(SFSymbol.named("wallet.pass.fill").image);
  icon.imageSize = new Size(14, 14);
  icon.tintColor = COLORS.mint;
  header.addSpacer(5);
  addText(header, "Расходы", 13, COLORS.text, true);
  if (categories && reviewCount) {
    header.addSpacer(7);
    const badge = header.addStack();
    badge.url = reviewURL;
    badge.backgroundColor = COLORS.card;
    badge.cornerRadius = 7;
    badge.setPadding(1, 6, 1, 6);
    addText(badge, reviewCount + " на проверку", 10, COLORS.warning, true);
  }
  header.addSpacer();
  const monthName = new Date(day + "T12:00:00")
    .toLocaleDateString("ru-RU", { month: "long" });
  addText(header, monthName + " · " + BASE(), 11, COLORS.soft);

  w.addSpacer(5);

  // ИТОГ МЕСЯЦА: крупно слева, прогноз справа
  const month = w.addStack();
  month.centerAlignContent();
  addText(month, shortHKD(stats.sums.month) + (incomplete ? "*" : ""), 24, COLORS.text, true);
  month.addSpacer(8);
  const sub = month.addStack();
  sub.layoutVertically();
  addText(sub, "за месяц", 10, COLORS.soft);
  addText(sub, stats.counts.month + " " + plural(stats.counts.month, "операция", "операции", "операций"), 10, COLORS.soft);
  month.addSpacer();
  const dom = Number(day.slice(8, 10));
  if (!incomplete && dom >= 3 && stats.sums.month > 0) {
    const dim = new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0).getDate();
    const fc = month.addStack();
    fc.layoutVertically();
    addText(fc, "прогноз", 10, COLORS.soft, true);
    addText(fc, "≈ " + shortHKD(Math.round(stats.sums.month / dom * dim)), 12, COLORS.mint, true);
  }

  w.addSpacer(compact ? 4 : categories ? 5 : 7);

  if (categories) {
    // CATEGORIES VIEW
    const totals = {};

    for (const e of data.events) {
      if (e.day.slice(0, 7) !==
          day.slice(0, 7))
        continue;

      if (e.day > day) continue;

      if (!["expense", "refund"]
        .includes(e.status))
        continue;

      const amount = hkdOf(e, fx);
      if (amount === null) continue;

      const category =
        categoryOf(e.merchant || "");

      totals[category] =
        (totals[category] || 0) + amount;
    }

    // Предупреждение и узкие экраны оставляют место только для четырёх строк.
    const rows = categoryRows(totals, compact ? 2 : 3);
    const barColors = [COLORS.mint, new Color("94BCFF"), new Color("AFACF8"), new Color("F1A6C4")];
    const otherColor = new Color("72899F");
    const peak = Math.max(1, ...rows.map(([, amount]) => Math.abs(amount)));
    const trackWidth = Math.max(45, Math.min(112, contentWidth - 197));
    for (const [i, [name, amount]] of rows.entries()) {
      const row = w.addStack();
      row.centerAlignContent();
      const title = row.addStack();
      title.size = new Size(94, 0);
      const other = i === rows.length - 1;
      const ink = other ? COLORS.soft : COLORS.text;
      addText(title, name, 11, ink);
      row.addSpacer();
      const track = row.addStack();
      track.size = new Size(trackWidth, 5);
      track.backgroundColor = COLORS.card;
      track.cornerRadius = 2.5;
      if (amount) {
        const fill = track.addStack();
        fill.size = new Size(Math.max(3, Math.round(trackWidth * Math.abs(amount) / peak)), 5);
        fill.backgroundColor = amount < 0 ? COLORS.warning : other ? otherColor : barColors[i];
        fill.cornerRadius = 2.5;
        track.addSpacer();
      }
      row.addSpacer();
      const value = row.addStack();
      value.size = new Size(87, 0);
      value.addSpacer();
      addText(value, shortHKD(amount), 12, amount < 0 ? COLORS.warning : ink, true);
      if (!other) w.addSpacer();
    }
  } else {
    const chips = [
      ["сегодня", shortHKD(stats.sums.today), COLORS.text],
      ["7 дней", shortHKD(stats.sums.week), COLORS.text]
    ];
    if (reviewCount) chips.push(["на проверку", String(reviewCount), COLORS.warning]);
    const chipRow = w.addStack();
    chipRow.centerAlignContent();
    chips.forEach(([label, value, color], i) => {
      if (i) chipRow.addSpacer();
      const ch = chipRow.addStack();
      ch.centerAlignContent();
      ch.backgroundColor = COLORS.card;
      ch.cornerRadius = 8;
      ch.setPadding(2, 5, 2, 5);
      // Тап по «на проверку» сразу открывает список
      if (label === "на проверку")
        ch.url = reviewURL;
      addText(ch, label, 10, COLORS.soft);
      ch.addSpacer(4);
      addText(ch, value, 11, color, true);
    });

    w.addSpacer(5);

    // LAST 7 DAYS CHART
    const dt = new Date(day + "T12:00:00");
    const points = [];

    for (let i = 6; i >= 0; i--) {
      const x = new Date(
        dt.getFullYear(),
        dt.getMonth(),
        dt.getDate() - i,
        12
      );

      const date = localDay(x);
      let total = 0;

      for (const e of data.events) {
        if (e.day !== date ||
            !["expense", "refund"]
              .includes(e.status))
          continue;

        const amount = hkdOf(e, fx);
        if (amount !== null)
          total += amount;
      }

      points.push({
        date,
        total
      });
    }

    const W = 610;
    const H = 112;
    const chartMax = 62;
    const plotBottom = 89;

    const ctx = new DrawContext();
    ctx.size = new Size(W, H);
    ctx.opaque = false;
    ctx.respectScreenScale = true;

    const max = Math.max(
      1, ...points.map(x => Math.abs(x.total))
    );

    for (let i = 0; i < 7; i++) {
      const cellW = W / 7;
      const bw = 32;
      const x = i * cellW +
        (cellW - bw) / 2;

      const height = points[i].total === 0
        ? 3
        : Math.max(
            4,
            Math.round(
              Math.abs(points[i].total) / max * chartMax
            )
          );

      ctx.setFillColor(
        points[i].total < 0 ? COLORS.warning : i === 6
          ? COLORS.mint
          : new Color("405B72")
      );

      ctx.fillRect(
        new Rect(
          x,
          plotBottom - height,
          bw,
          height
        )
      );

      ctx.setTextAlignedCenter();
      // Сумма за день над столбиком
      if (points[i].total !== 0) {
        ctx.setFont(Font.semiboldSystemFont(15));
        ctx.setTextColor(COLORS.text);
        ctx.drawTextInRect(
          Math.round(points[i].total).toLocaleString("en-HK"),
          new Rect(i * cellW, plotBottom - height - 19, cellW, 18)
        );
      }

      ctx.setFont(
        Font.mediumSystemFont(17)
      );
      ctx.setTextColor(COLORS.soft);

      ctx.drawTextInRect(
        points[i].date.slice(8),
        new Rect(
          i * cellW, 92, cellW, 18
        )
      );
    }

    const image = w.addImage(ctx.getImage());
    image.imageSize = new Size(Math.min(305, contentWidth), compact ? 47 : 54);

  }

  if (incomplete) {
    w.addSpacer(2);

    addText(
      w,
      "* Неполные данные · " + (stats.missing.length ? "нет курса " + stats.missing.join(", ") : "ошибка чтения"),
      8,
      COLORS.warning
    );
  }

  return w;
}

// ===== ALERTS =====

async function message(title, body) {
  const a = new Alert();
  a.title = title;
  a.message = body;
  a.addAction("OK");
  await a.presentAlert();
}

async function choose(title, body, actions) {
  const a = new Alert();
  a.title = title;
  a.message = body || "";

  actions.forEach(x => a.addAction(x));
  a.addCancelAction("Отмена");

  return await a.presentSheet();
}

// ===== MANUAL ENTRY =====

async function saveJournalEdit(e, patch) {
  if (e.status === "expense") {
    const audit = auditHistory(true);
    if (audit.errors) {
      await message("Правка не сохранена", "Есть ошибки чтения. Не удалось проверить связанные возвраты.");
      return false;
    }
    const linked = audit.records.find(x => x.status === "refund" && x.matchedExpense === e.id);
    if (linked) {
      await message("Покупка связана с возвратом",
        "Сначала исключи возврат от " + linked.day + " в журнале. Иначе он продолжит уменьшать расходы.");
      return false;
    }
  }
  saveOverride(e, patch);
  return true;
}

async function manualEntry(original = null) {
  const kind = await choose(
    "Тип операции",
    "Возврат уменьшает расходы",
    ["Расход", "Возврат"]
  );

  if (kind < 0) return;

  const a = new Alert();

  a.title = original
    ? "Проверить и исправить"
    : "Добавить вручную";

  a.addTextField(
    "Сумма",
    original && original.amountMinor
      ? String(
          original.amountMinor /
          (10 ** DECIMALS[original.currency])
        )
      : ""
  );

  a.addTextField(
    "Валюта",
    original && original.currency || BASE()
  );

  a.addTextField(
    "Магазин",
    original && original.merchant || ""
  );

  if (!original)
    a.addTextField(
      "Дата YYYY-MM-DD",
      localDay(new Date())
    );

  a.addAction("Проверить");
  a.addCancelAction("Отмена");

  if (await a.presentAlert() < 0)
    return;

  const currency =
    currencyCode(a.textFieldValue(1));

  const merchant =
    normalize(a.textFieldValue(2)).slice(0, 240);

  const day = original
    ? original.day
    : a.textFieldValue(3).trim();

  let amountMinor;

  try {
    if (!currency)
      throw new Error("Неизвестная валюта");

    amountMinor = parseMinor(
      a.textFieldValue(0),
      currency,
      true
    );

    if (!merchant)
      throw new Error("Укажи магазин");

    if (!validDay(day))
      throw new Error("Неверная дата");
  } catch (e) {
    await message("Не сохранено", e.message);
    return;
  }

  const seen = !kind && original && (original.duplicateOf ||
    (original.transactionId && loadMonth(day).events.some(e =>
      e.id !== original.id && e.status === "expense" && e.source === original.source &&
      e.transactionId === original.transactionId)));
  const confirm = await choose(
    seen ? "Возможный повтор" : "Сохранить?",
    (seen ? "Сходная операция уже есть в журнале. Это отдельный расход?\n\n" : "") +
    (kind ? "Возврат: " : "Расход: ") +
      formatMoney(amountMinor, currency) +
      "\n" + merchant +
      "\n" + day,
    [seen ? "Да, учесть отдельно" : "Сохранить"]
  );

  if (confirm !== 0) return;

  const patch = {
    status: kind ? "refund" : "expense",
    amountMinor,
    currency,
    merchant,
    confirmed: true,
    reason: "Проверено вручную"
  };

  if (original) {
    if (!await saveJournalEdit(original, patch)) return;
  } else {
    const now = new Date();

    saveEvent({
      schema: 1,
      id: UUID.string(),
      day,
      receivedAt: now.toISOString(),
      utcOffsetMinutes:
        -now.getTimezoneOffset(),
      source: "Manual",
      origin: "manual",
      raw: "",
      ...patch
    });
  }

  await message(
    "Сохранено",
    formatMoney(amountMinor, currency) +
      "\n" + merchant
  );
}

// ===== JOURNAL =====

function statusName(e) {
  return {
    expense: "Расход",
    refund: "Возврат",
    review: "На проверке",
    ignored: "Исключено"
  }[e.status];
}

async function eventDetails(e) {
  const amount = e.amountMinor && e.currency
    ? formatMoney(e.amountMinor, e.currency)
    : "Сумма не назначена";

  const first = e.duplicateOf && auditHistory(true).records.find(x => x.id === e.duplicateOf);
  const pair = first ? "\nПервая запись · " + first.source + " · " + first.day + " " + clockTime(first) +
    " · разница " + Math.round(Math.abs(Date.parse(e.receivedAt) - Date.parse(first.receivedAt)) / 1000) +
    " с" + (first.raw === e.raw ? " · текст совпадает" : " · текст отличается") : "";

  const n = await choose(
    statusName(e) + " · " + amount,
    (e.merchant || e.source) +
      "\n" + e.day + " " + clockTime(e) + " · " + e.source +
      "\n\n" + (e.reason || "") + pair +
      "\n\nТекст:\n" +
      e.raw.slice(0, 1500),
    [
      "Подтвердить / исправить",
      "Исключить из расходов",
      "Запомнить категорию магазина"
    ]
  );

  if (n === 0) {
    await manualEntry(e);
    return;
  }

  if (n === 1) {
    const ok = await choose(
      "Исключить запись?",
      "Запись останется в журнале",
      ["Исключить"]
    );

    if (ok === 0)
      await saveJournalEdit(e, {
        status: "ignored",
        reason: "Исключено вручную",
        confirmed: true
      });

    return;
  }

  if (n === 2) {
    if (!e.merchant) {
      await message(
        "Нет магазина",
        "Сначала исправь название"
      );
      return;
    }

    const choice = await choose(
      "Категория: " + e.merchant,
      "Применится к прошлым и будущим покупкам",
      CATEGORIES
    );

    if (choice >= 0) {
      teachMerchant(
        e.merchant,
        CATEGORIES[choice]
      );

      await message(
        "Сохранено",
        e.merchant + " → " +
          CATEGORIES[choice]
      );
    }
  }
}

async function journal() {
  const ask = new Alert();

  ask.title = "Журнал";
  ask.addTextField(
    "Месяц YYYY-MM",
    localDay(new Date()).slice(0, 7)
  );

  ask.addAction("Открыть");
  ask.addCancelAction("Отмена");

  if (await ask.presentAlert() < 0)
    return;

  const month =
    ask.textFieldValue(0).trim();

  if (!validDay(month + "-01")) {
    await message(
      "Неверная дата",
      "Например: 2026-10"
    );
    return;
  }

  while (true) {
    const data = loadMonth(month + "-01");

    const sorted = data.events.slice()
      .sort((a, b) =>
        b.receivedAt.localeCompare(a.receivedAt)
      );

    const t = new UITable();
    t.showSeparators = true;

    let selected = null;

    const totals = {};

    for (const e of sorted) {
      if (!["expense", "refund"]
        .includes(e.status))
        continue;

      totals[e.currency] =
        (totals[e.currency] || 0) +
        (e.status === "refund" ? -1 : 1) *
        e.amountMinor;
    }

    const header = new UITableRow();
    header.isHeader = true;
    header.height = 70;

    header.addText(
      month + " · учтено",
      Object.keys(totals).map(
        k => formatMoney(totals[k], k)
      ).join(" / ") || "Нет расходов"
    );

    t.addRow(header);

    if (data.errors.length) {
      const r = new UITableRow();
      r.addText(
        "Ошибок чтения: " + data.errors.length,
        "Итог может быть неполным"
      );
      t.addRow(r);
    }

    for (const e of sorted) {
      const r = new UITableRow();
      r.height = 65;

      const amount =
        e.amountMinor && e.currency
          ? formatMoney(
              e.amountMinor,
              e.currency
            )
          : "";

      r.addText(
        (e.merchant || e.source) +
          (amount ? " · " + amount : ""),
        e.day + " " + clockTime(e) + " · " + e.source + " · " + statusName(e)
      );

      r.onSelect = () => {
        selected = e;
      };

      t.addRow(r);
    }

    if (!sorted.length) {
      const r = new UITableRow();
      r.addText(
        "Пока пусто",
        "Новых платежей ещё нет"
      );
      t.addRow(r);
    }

    await t.present();

    if (!selected) break;

    await eventDetails(selected);
  }
}

// ===== UNCATEGORIZED =====

function uncategorized(day) {
  const data = loadMonth(day);
  const byKey = new Map();

  for (const e of data.events) {
    if (!["expense", "refund"].includes(e.status))
      continue;
    if (!e.merchant ||
        categoryOf(e.merchant) !== "Без категории")
      continue;

    const key = merchantKey(e.merchant);
    if (!key) continue;

    const item = byKey.get(key) || {
      merchant: e.merchant,
      count: 0,
      totals: {}
    };

    item.count++;
    item.totals[e.currency] =
      (item.totals[e.currency] || 0) +
      (e.status === "refund" ? -1 : 1) *
      e.amountMinor;

    byKey.set(key, item);
  }

  const fx = readFx();

  return Array.from(byKey.values())
    .map(x => ({
      ...x,
      hkd: Object.entries(x.totals).reduce(
        (sum, [c, minor]) =>
          sum + (hkdOf({
            currency: c,
            amountMinor: minor,
            status: "expense"
          }, fx) || 0),
        0
      )
    }))
    .sort((a, b) => b.hkd - a.hkd);
}

async function sortUncategorized() {
  const list = uncategorized(localDay(new Date()));

  if (!list.length) {
    await message(
      "Всё разобрано",
      "В этом месяце нет магазинов без категории"
    );
    return;
  }

  const choices = CATEGORIES
    .filter(c => c !== "Без категории")
    .concat(["Пропустить"]);

  let done = 0;

  for (let i = 0; i < list.length; i++) {
    const x = list[i];

    const amounts = Object.entries(x.totals)
      .map(([c, minor]) => formatMoney(minor, c))
      .join(" / ");

    const n = await choose(
      x.merchant,
      amounts + " · операций: " + x.count +
        "\n" + (i + 1) + " из " + list.length +
        "\nКатегория запомнится для магазина",
      choices
    );

    if (n < 0) break;
    if (choices[n] === "Пропустить") continue;

    teachMerchant(x.merchant, choices[n]);
    done++;
  }

  if (done)
    await message(
      "Сохранено",
      "Категорий назначено: " + done
    );
}

// ===== EXPORT =====

async function exportData() {
  const ok = await choose(
    "Экспорт содержит личные данные",
    "Суммы, магазины и тексты уведомлений",
    ["Создать JSON"]
  );

  if (ok !== 0) return;

  const s = store();

  const result = {
    application: "SpendWidget",
    version: VERSION,
    exportedAt: new Date().toISOString(),
    records: [],
    readErrors: []
  };

  const months = Array.from(
    new Set(
      s.fm.listContents(s.root)
        .filter(validDay)
        .map(d => d.slice(0, 7))
    )
  ).sort();

  for (const month of months) {
    const data = loadMonth(month + "-01");

    result.records.push(...data.events);
    result.readErrors.push(...data.errors);
  }

  const path = s.fm.joinPath(
    s.fm.temporaryDirectory(),
    "SpendWidget-export-" +
      localDay(new Date()) + ".json"
  );

  s.fm.writeString(
    path,
    JSON.stringify(result, null, 2)
  );

  await ShareSheet.present([path]);
}

// ===== TEST =====

async function testText() {
  const a = new Alert();

  a.title = "Тест уведомления";
  a.message = "Проверка без записи в журнал";

  a.addTextField(
    "Источник: Mox / Octopus / Alipay / WeChat",
    "Octopus"
  );

  a.addTextField(
    "Текст",
    "HK$10.00 for Train\nYour new balance is HK$100.00."
  );

  a.addAction("Проверить");
  a.addCancelAction("Отмена");

  if (await a.presentAlert() < 0)
    return;

  const parsed = parseNotification({
    source: sourceName(
      a.textFieldValue(0)
    ),
    raw: a.textFieldValue(1),
    tooLong: false
  });

  await message(
    "Результат — без записи",
    parsed.status === "expense"
      ? formatMoney(
          parsed.amountMinor,
          parsed.currency
        ) + "\n" +
        parsed.merchant +
        "\nКатегория: " +
        categoryOf(parsed.merchant)
      : parsed.reason
  );
}

// ===== SETTINGS MENU =====

function modeName(m) {
  return {
    parse: "считается",
    ignore: "исключён",
    review: "на проверку"
  }[m];
}

async function settingsMenu() {
  const b = await choose(
    "Валюта итогов",
    "Сейчас: " + BASE(),
    ["HKD — Гонконг", "CNY — юани"]
  );
  if (b >= 0) saveSettings({ base: BASES[b] });

  for (const [key, name, hint] of [
    ["alipay", "Alipay", "Исключить, если оплата идёт через учитываемый банк (Mox)"],
    ["wechat", "WeChat Pay", ""]
  ]) {
    const m = await choose(
      name + ": " + modeName(settings()[key]),
      hint,
      ["Считать расходом", "Исключить", "Отправлять на проверку"]
    );
    if (m >= 0) saveSettings({ [key]: PAY_MODES[m] });
  }

  await updateFx(true);
  await message(
    "Сохранено",
    "Итоги в " + BASE() +
      "\nAlipay: " + modeName(settings().alipay) +
      "\nWeChat: " + modeName(settings().wechat)
  );
}

// Сверка работает только на телефоне, без запроса курсов, записи в журнал и экспорта.
function clockTime(e) {
  const date = new Date(Date.parse(e.receivedAt) + (e.utcOffsetMinutes || 0) * 60000);
  return pad(date.getUTCHours()) + ":" + pad(date.getUTCMinutes());
}

function reviewLabel(e) {
  if (e.duplicateOf) return "Возможный повтор";
  if (e.source === "Unknown") return "Источник не определён";
  if (/разбор выключен/.test(e.reason)) return "Проверка по настройкам";
  if (/возврат|пополн|отмен|поступлен/i.test(e.reason)) return "Возврат, перевод или отмена";
  if (/сумм|валют|знак/i.test(e.reason)) return "Сумма или валюта";
  if (canBulkIgnore(e)) return "Служебное";
  return "Неизвестный формат";
}

function reviewBreakdown(list) {
  const groups = new Map();
  for (const e of list) {
    const key = e.source + " · " + reviewLabel(e);
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  return [...groups].sort((a, b) => b[1] - a[1]);
}

function auditHistory(includeArchive = false) {
  const s = store();
  const months = [...new Set(s.fm.listContents(s.root).filter(validDay).map(d => d.slice(0, 7)))].sort();
  const events = [], errors = new Set();
  for (const m of months) {
    const data = loadMonth(m + "-01", includeArchive);
    events.push(...data.events);
    for (const path of data.errors) errors.add(path);
  }

  const counts = { expenses: 0, held: 0, skipped: 0 };
  const pairs = [], flagged = [], anomalies = [], queue = [];
  const byId = new Map(events.map(e => [e.id, e]));
  const byTx = new Map(), byAmount = new Map();
  for (const e of events.sort((a,b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt))) {
    if (e.status === "review") queue.push(e);
    if (e.duplicateOf) {
      if (e.status === "review") counts.held++;
      else counts.skipped++;
      flagged.push([byId.get(e.duplicateOf), e]);
    }
    if (e.status !== "expense") continue;
    counts.expenses++;
    // Здесь критерий шире рабочего фильтра. Такие пары только показываем.
    const tx = e.transactionId && JSON.stringify([e.source, e.transactionId]);
    const key = e.currency + "|" + e.amountMinor;
    const time = Date.parse(e.receivedAt);
    const nearby = (byAmount.get(key) || []).filter(p => time - Date.parse(p.receivedAt) <= 600000);
    const before = (tx && byTx.get(tx)) || nearby.find(p => {
      if (p.source === e.source && p.transactionId && e.transactionId && p.transactionId !== e.transactionId)
        return false;
      const sameShop = merchantKey(p.merchant) === merchantKey(e.merchant);
      return sameShop || (p.source !== e.source && time - Date.parse(p.receivedAt) <= DUPLICATE_WINDOW_MS);
    });
    if (before) pairs.push([before, e]);
    if (tx) byTx.set(tx, e);
    byAmount.set(key, [e, ...nearby]);
    if (e.origin === "notification" && !e.confirmed &&
        (paymentFailed(e.raw) || serviceNotice(e.source, e.raw) ||
         (/Транзакция Wallet/.test(e.reason) && /(?:^|·)\s*[-−(]|\d,\d{1,2}(?!\d)/.test(e.raw))))
      anomalies.push(e);
  }
  return { records: events, months, counts, pairs, flagged, anomalies, breakdown: reviewBreakdown(queue), errors: errors.size };
}

async function showAudit() {
  const a = auditHistory();
  const table = new UITable();
  table.showSeparators = true;
  function row(title, subtitle, header = false) {
    const r = new UITableRow();
    r.isHeader = header;
    r.height = 66;
    r.addText(title, subtitle);
    table.addRow(r);
  }
  function item(e) {
    if (!e) return "Исходная запись недоступна";
    return e.day + " " + clockTime(e) + " · " + e.source + " · " + (e.merchant || "без магазина") +
      (e.amountMinor && e.currency ? " · " + formatMoney(e.amountMinor, e.currency) : "");
  }
  const range = a.months.length ? a.months[0] + " — " + a.months[a.months.length - 1] : "Нет записей";
  row("Повторы · " + range, "Учтено расходов — " + a.counts.expenses + ". Ошибок чтения — " + a.errors, true);
  row("Обе операции учтены · " + a.pairs.length,
    "Сходные суммы и магазины за 10 минут или разные источники за 2 минуты. Это повод сверить журнал.", true);
  for (const [first, second] of a.pairs.reverse()) row(item(first), item(second));
  if (a.anomalies.length) {
    row("Стоит сверить сумму или статус · " + a.anomalies.length, "Признаки ошибки в старом уведомлении", true);
    for (const e of a.anomalies.reverse()) row(item(e), "Проверь исходное списание в журнале");
  }
  row("Вторая запись не учтена", "На проверке — " + a.counts.held + ". Исключено — " + a.counts.skipped, true);
  for (const [first, second] of a.flagged.reverse()) row(item(first), statusName(second) + " · " + item(second));
  row("Причины проверки за все месяцы", "Ни одна из этих записей не увеличивает итог", true);
  for (const [reason, n] of a.breakdown) row(reason, String(n));
  row("Журнал не изменён", "Для исправления открой «Журнал / исправления» и выбери месяц.");
  await table.present();
}

// Локальный архив. Исходные файлы остаются резервной копией.
// Сначала находим дубли, затем скрываем только неучтённые уведомления.
function archivePath() {
  const {fm, root} = store();
  return fm.joinPath(root, "archive-v1.json");
}

function archiveKeys(strict = false) {
  const {fm} = store();
  const p = archivePath();
  try {
    const file = fm.fileExists(p) ? p : p + ".previous";
    if (!fm.fileExists(file)) return new Set();
    const a = JSON.parse(fm.readString(file));
    if (a.schema !== 1 || !Array.isArray(a.ids) ||
        !a.ids.every(x => typeof x === "string" && /^\d{4}-\d\d-\d\d\/[a-zA-Z0-9-]+$/.test(x)))
      throw new Error("Некорректный архив");
    return new Set(a.ids);
  } catch (_) {
    if (strict) throw new Error("Архив не читается. Данные оставлены на месте.");
    return new Set();
  }
}
function eventKey(e) { return e.day + "/" + e.id; }

function canArchive(e) {
  if (e.origin !== "notification" || e.confirmed || e.editedAt ||
      !["review","ignored"].includes(e.status)) return false;
  const op = overridePath(e);
  const {fm} = store();
  return !fm.fileExists(op) && !fm.fileExists(op + ".previous");
}

function isJunk(e) {
  if (e.amountMinor || e.raw.length >= MAX_TEXT) return false;
  const raw = normalize(e.raw);
  if (raw === "[Код подтверждения скрыт]" || isEmptyNotice(raw) ||
      isEmptyWalletJSON(raw, e.source) || (e.source === "Mox" && moxService(raw))) return true;
  if (/\b(?:refund\w*|transfer\w*|reversal|chargeback|spent|approved|paid|debited|successfully|deposit|fee)\b|退款|转账|轉賬/i.test(raw)) return false;
  if (serviceNotice(e.source, raw) || declinedPayment(raw)) return true;
  if (!["Mox", "SC", "Octopus"].includes(e.source)) return false;
  const r = parseNotification({source:e.source, raw});
  return r.status === "ignored" && r.reason === "Служебное уведомление банка";
}

function exactCopy(e, first) {
  if (!first || first.status !== "expense" || first.origin !== "notification" ||
      first.source !== e.source || e.status !== "ignored" ||
      first.currency !== e.currency || first.amountMinor !== e.amountMinor ||
      !merchantKey(e.merchant) || merchantKey(e.merchant) !== merchantKey(first.merchant)) return false;
  if (e.transactionId && first.transactionId)
    return e.transactionId === first.transactionId && e.duplicateReason === "transactionId";
  return e.duplicateReason === "retry" && !!normalize(e.raw) && e.raw === first.raw &&
    Math.abs(Date.parse(e.receivedAt) - Date.parse(first.receivedAt)) <= RETRY_WINDOW_MS;
}

function cleanupPlan(includeArchive = true) {
  const ids = archiveKeys(true);
  const audit = auditHistory(includeArchive);
  const byId = new Map(audit.records.map(e => [e.id, e]));
  const junk = [], copies = [], queue = [], booked = [];
  for (const e of audit.records) {
    if (e.status === "expense" || e.status === "refund")
      booked.push([eventKey(e), e.status, e.amountMinor, e.currency]);
    if (canArchive(e)) {
      if (ids.has(eventKey(e))) continue;
      if (exactCopy(e, byId.get(e.duplicateOf))) copies.push(e);
      else if (isJunk(e)) junk.push(e);
    }
    if (e.status === "review") queue.push(e);
  }
  return {junk, copies, queue:queue.reverse(), booked, errors:audit.errors, archived:ids.size, audit};
}

function writeArchive(ids) {
  const sorted = [...ids].sort();
  atomicWrite(archivePath(), {schema:1, ids:sorted});
  if (JSON.stringify([...archiveKeys(true)].sort()) !== JSON.stringify(sorted))
    throw new Error("Не удалось проверить архив");
}

function applyCleanup(preview) {
  const current = cleanupPlan();
  const selection = plan => [...plan.junk, ...plan.copies].map(eventKey).sort();
  if (preview.errors || current.errors || JSON.stringify(selection(preview)) !== JSON.stringify(selection(current)))
    throw new Error("Журнал изменился или прочитан не полностью. Открой проверку заново.");
  const previous = archiveKeys(true);
  const ids = new Set([...previous, ...selection(current)]);
  if (ids.size === previous.size) return 0;
  try {
    writeArchive(ids);
    const after = cleanupPlan(false);
    if (after.errors || JSON.stringify(after.booked) !== JSON.stringify(current.booked))
      throw new Error("Состав операций изменился. Очистка отменена.");
  } catch (error) {
    writeArchive(previous);
    throw error;
  }
  return ids.size - previous.size;
}

function restoreCleanup() { writeArchive(new Set()); }

// В списке скрываем номера, адресатов переводов и суммы из неразобранных сообщений.
function reviewHint(e) {
  if (e.duplicateOf) return "Возможный повтор · " + (e.merchant || e.source);
  const text = normalize(e.raw);
  if (/\byou transferred\b/i.test(text)) return "Исходящий перевод";
  if (/\bsent\s+(?:HKD|USD|CNY|HK\$)/i.test(text)) return "Возможный перевод";
  if (/\brefund(?:ed)?\b/i.test(text)) return "Возврат";
  if (/\byou received\b/i.test(text)) return "Поступление";
  if (/\byou spent\b/i.test(text)) return "Возможная покупка";
  if (text.length >= MAX_TEXT || text.startsWith("[")) return reviewLabel(e);
  return text.replace(/\b\S+@\S+|https?:\/\/\S+/gi, "…")
    .replace(/[\d*][\d*., -]*/g, "… ").split(/\s+(?:to|from|at)\s+/i)[0].slice(0,55) || reviewLabel(e);
}

// Окончательное зачисление от Mox. Обещание возврата или отмена не подходят.
function moxCredit(e) {
  if (e.source !== "Mox" || e.origin !== "notification" || e.amountMinor ||
      e.duplicateOf || e.status !== "review" || e.confirmed || e.editedAt) return null;
  const raw = normalize(e.raw);
  if (raw.length >= MAX_TEXT || paymentFailed(raw) ||
      /\b(?:pending|requested|processing|spent|debited|fee|partial reversal)\b|…|\.{3}/i.test(raw)) return null;
  const m = raw.match(/^you got\s+([A-Z]{3}|HK\$)\s*([\d,.]+)\s+refund from\s+(.{1,240}?)\.?\s*(?:any doubt call [\d +()-]+\.?)?$/i);
  if (!m) return null;
  const merchant = m[3].replace(/[.,;\\ ]+$/, "").trim();
  if (!merchant || /\b(?:refund|you got|payment|reversal)\b/i.test(merchant)) return null;
  const currency = currencyCode(m[1]);
  if (!currency) return null;
  try { return {merchant, currency, amountMinor:parseMinor(m[2], currency)}; }
  catch (_) { return null; }
}

// Привязываем возврат к конкретной покупке только при однозначном совпадении.
// Уже учтённые возвраты и повторные уведомления не вычитаем второй раз.
function creditPlan(plan) {
  const events = plan.audit.records;
  const list = plan.queue.filter(canArchive).map(e => ({e, credit:moxCredit(e)})).filter(x => x.credit);
  // В уведомлении Mox о возврате Alipay после обратной косой черты
  // бывает сокращённое название района. Отделяем его только у возврата.
  const shop = x => normalize(x.merchant).toLowerCase().replace(/[.,;\\ ]+$/, "");
  const vendor = x => shop(x).replace(/^(alipay\*[^\\]{3,})\\[a-z]{1,24}$/, "$1").trim();
  const same = (a,b) => vendor(a) === vendor(b) && a.currency === b.currency;
  const matched = [], unmatched = [];
  for (const {e, credit} of list) {
    const at = Date.parse(e.receivedAt);
    const candidates = events.filter(p => p.status === "expense" && p.source === e.source &&
      same(p,credit) && p.amountMinor === credit.amountMinor && Date.parse(p.receivedAt) < at);
    const single = candidates.length === 1 ? candidates[0] : null;
    const conflict = !single || !vendor(credit) || GENERIC_MERCHANTS.has(merchantKey(vendor(credit))) ||
      (shop(single) !== shop(credit) && (shop(single) !== vendor(credit) ||
        at - Date.parse(single.receivedAt) > 7 * 86400000)) ||
      list.some(x => x.e.id !== e.id && same(x.credit,credit) && x.credit.amountMinor === credit.amountMinor) ||
      events.some(x => x.id !== e.id && (
        (e.transactionId && x.source === e.source && x.transactionId === e.transactionId &&
          (x.status === "refund" || x.status === "review")) ||
        (x.status === "refund" && x.matchedExpense === single.id) ||
        (x.status === "refund" && !x.matchedExpense && same(x,credit) &&
          Date.parse(x.receivedAt) >= Date.parse(single.receivedAt)) ||
        (x.source === e.source && x.amountMinor === credit.amountMinor && same(x,credit) &&
          (x.status === "review" || (x.status === "ignored" && x.duplicateKey && x.confirmed)) &&
          Date.parse(x.receivedAt) <= at) ||
        (x.source === e.source && x.confirmed && normalize(x.raw) === normalize(e.raw))));
    const item = {e, credit, purchase:conflict ? null : single};
    (conflict ? unmatched : matched).push(item);
  }
  return {matched, unmatched};
}

function applyCredits(items, subtract) {
  const current = cleanupPlan();
  if (current.errors) throw new Error("Есть ошибки чтения. Проверь журнал.");
  const credits = creditPlan(current);
  const live = subtract ? credits.matched : credits.unmatched;
  if (JSON.stringify(items) !== JSON.stringify(live))
    throw new Error("Журнал изменился. Открой сверку заново.");
  let n = 0;
  for (const {e, credit, purchase} of live) {
    if (!canArchive(e)) throw new Error("Запись уже изменена. Повтори сверку.");
    const patch = subtract ? {
      ...credit, merchant:purchase.merchant, status:"refund", confirmed:true, matchedExpense:purchase.id,
      reason:"Зачисление Mox · покупка " + purchase.day
    } : {status:"ignored", confirmed:true, reason:"Возврат Mox без однозначной покупки · не вычтен"};
    saveOverride(e, patch);
    n++;
  }
  return n;
}

async function reconcileCredits(plan) {
  const {matched, unmatched} = creditPlan(plan);
  const take = matched.length > 0;
  const rows = take ? matched : unmatched;
  const labels = rows.map(({e,credit,purchase}) => e.day.slice(5) + " · " +
    credit.merchant + " · " + formatMoney(credit.amountMinor, credit.currency) +
    (purchase ? " ← " + purchase.day.slice(5) + " · " +
      (credit.merchant !== purchase.merchant ? purchase.merchant + " · " : "") +
      formatMoney(purchase.amountMinor, purchase.currency) : ""));
  for (let page = 0; page < rows.length; page += 3) {
    const last = page + 3 >= rows.length;
    const action = take ? "Вычесть зачисленные возвраты" : "Оставить в журнале без вычета";
    const title = take ? "Найдены покупки" : "Нет однозначной пары";
    const n = await choose(title + " · " + (page+1) + "–" + Math.min(page+3, rows.length) + " из " + rows.length,
      labels.slice(page, page+3).join("\n"), [last ? action + " (" + rows.length + ")" : "Дальше", "Назад"]);
    if (n !== 0) return;
  }
  const count = applyCredits(rows, take);
  await message(take ? "Возвраты учтены" : "Вычета нет",
    "Обработано " + count + ". Исправить можно в журнале.");
}


async function cleanupMenu() {
  while (true) {
    const p = cleanupPlan();
    const a = p.audit;
    const actions = [];
    if (!p.errors && (p.copies.length || p.junk.length)) actions.push("Убрать мусор и точные копии");
    const credits = creditPlan(p);
    if (!p.errors && (credits.matched.length || credits.unmatched.length))
      actions.push("Сверить возвраты");
    if (p.queue.length) actions.push("Разобрать за все месяцы");
    if (a.pairs.length || a.anomalies.length) actions.push("Сверить учтённые операции");
    if (p.archived) actions.push("Вернуть из архива");
    actions.push("Готово");
    const i = await choose("Журнал · " + a.months.length + " мес.",
      "Расходов " + a.counts.expenses + " · ошибок чтения " + p.errors +
      "\nПохожих пар в итоге " + a.pairs.length + " · аномалий " + a.anomalies.length +
      "\nНа проверке " + p.queue.length + " · в архиве " + p.archived +
      "\nВозвратов учтено " + a.records.filter(e => e.status === "refund").length +
      "\nМусор " + p.junk.length + " · точные копии " + p.copies.length, actions);
    if (i < 0 || actions[i] === "Готово") return;
    if (actions[i] === "Убрать мусор и точные копии") {
      const ok = await choose("Убрать из журнала?",
        "В архив на iPhone попадут только служебные уведомления и копии. Исходники останутся на телефоне. Можно вернуть всё из архива.",
        ["В архив (" + (p.junk.length + p.copies.length) + ")"]);
      if (ok === 0) {
        const n = applyCleanup(p);
        await message("В архиве ещё " + n, "Проверено. Покупки и возвраты не изменились.");
      }
    } else if (actions[i] === "Сверить возвраты") {
      await reconcileCredits(p);
    } else if (actions[i] === "Вернуть из архива") {
      if (await choose("Вернуть все записи?", "Вернутся в журнал, с сохранением правок.", ["Вернуть"]) === 0)
        restoreCleanup();
    } else if (actions[i] === "Сверить учтённые операции") {
      await showAudit();
    } else {
      await reviewAll();
    }
  }
}

async function reviewAll() {
  let page = 0;
  const size = 6;
  while (true) {
    const list = cleanupPlan().queue;
    if (!list.length) return;
    if (page * size >= list.length) page = 0;
    const part = list.slice(page * size, (page + 1) * size);
    const choices = part.map(e => e.day.slice(5) + " · " + e.source + " · " + reviewHint(e));
    if (list.length > size) choices.push("Следующая страница");
    choices.push("Назад");
    const n = await choose("На проверке · " + list.length,
      "Стр. " + (page + 1) + " из " + Math.ceil(list.length / size) + " · без влияния на итог", choices);
    if (n < 0 || choices[n] === "Назад") return;
    if (n === part.length) page = (page + 1) % Math.ceil(list.length / size);
    else await eventDetails(part[n]);
  }
}

// ===== MENU =====

async function appMenu() {
  while (true) {
    const pending = uncategorized(
      localDay(new Date())
    ).length;
    const toReview = reviewQueue(localDay(new Date())).length;

    const selected = await choose(
      "SpendWidget v" + VERSION,
      "Итоги в " + BASE() +
        ". Alipay: " + modeName(settings().alipay) +
        ". WeChat: " + modeName(settings().wechat) + ".",
      [
        "Разобрать и очистить журнал",
        "Предпросмотр — обзор",
        "Предпросмотр — категории",
        "Журнал / исправления",
        "Разобрать без категории (" + pending + ")",
        "Добавить вручную",
        "Тест уведомления",
        "Экспорт JSON",
        "Обновить курс " + BASE(),
        "Настройки: валюта и Alipay/WeChat",
        "На проверку (" + toReview + ")",
        "Проверить повторы"
      ]
    );

    if (selected < 0) return;
    if (selected === 0) { await cleanupMenu(); continue; }
    const choice = selected - 1;
    if (choice === 0 || choice === 1) {
      const day = localDay(new Date());
      const fx = await updateFx(false);

      const w = renderWidget(
        loadPeriods(day),
        fx,
        choice === 0
          ? "OVERVIEW"
          : "CATEGORIES"
      );

      await w.presentMedium();
    }

    if (choice === 2)
      await journal();

    if (choice === 3)
      await sortUncategorized();

    if (choice === 4)
      await manualEntry();

    if (choice === 5)
      await testText();

    if (choice === 6)
      await exportData();

    if (choice === 7) {
      const fx = await updateFx(true);
      const other = BASE() === "CNY" ? "HKD" : "CNY";

      await message(
        "Курс " + BASE(),
        fx
          ? "Данные на " + fx.date +
            "\nJPY за " + BASE() + ": " +
            fx.rates.JPY +
            "\n" + other + " за " + BASE() + ": " +
            fx.rates[other]
          : "Курс недоступен"
      );
    }

    if (choice === 8)
      await settingsMenu();

    if (choice === 9)
      await reviewMenu();

    if (choice === 10)
      await showAudit();
  }
}

// Операции на проверке за текущий месяц: не входят в сумму до решения
function reviewQueue(day) {
  return loadMonth(day).events
    .filter(e => e.status === "review" && e.day.slice(0, 7) === day.slice(0, 7))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

function canBulkIgnore(e) {
  // Пустое поле суммы бывает и у нераспознанных платежей. Оставляем
  // пользователю все записи с цифрами, обрезанным текстом или спорным статусом.
  if (e.amountMinor || !e.raw || e.raw.length >= MAX_TEXT || /\p{N}/u.test(e.raw))
    return false;
  if (!["Octopus", "Mox", "SC"].includes(e.source)) return false;
  return parseNotification({ source: e.source, raw: e.raw, tooLong: false }).status === "ignored";
}

async function reviewMenu() {
  while (true) {
    const list = reviewQueue(localDay(new Date()));
    if (!list.length) {
      await message("На проверку", "Всё разобрано");
      return;
    }
    const junk = list.filter(canBulkIgnore);
    const breakdown = reviewBreakdown(list);
    const options = list.map(e =>
        e.day.slice(8, 10) + "." + e.day.slice(5, 7) + " · " +
        (e.amountMinor && e.currency ? formatMoney(e.amountMinor, e.currency) : "без суммы") +
        " · " + (e.merchant || e.source) + " · " + reviewLabel(e));
    if (junk.length) options.unshift("Исключить служебные уведомления без сумм (" + junk.length + ")");
    const n = await choose(
      "На проверку: " + list.length,
      breakdown.slice(0, 4).map(([key, count]) => key + " — " + count).join("\n") +
        "\nВ итог пока не входят",
      options
    );
    if (n < 0) return;
    if (junk.length && n === 0) {
      for (const e of junk)
        saveOverride(e, { status: "ignored", reason: "Служебное или без суммы — исключено", confirmed: true });
      continue;
    }
    await eventDetails(list[junk.length ? n - 1 : n]);
  }
}

// ===== WEEKLY SUMMARY =====
// В воскресенье вечером (с 19:00) один раз присылает итог недели.
function weekTotals(day, fx) {
  const d = new Date(day + "T12:00:00");
  const dayAt = n => localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - n, 12));
  const from = dayAt(13), mid = dayAt(6);
  const months = [...new Set([from.slice(0, 7), mid.slice(0, 7), day.slice(0, 7)])];
  const data = months.map(m => loadMonth(m + "-01"));
  const errors = new Set(data.flatMap(m => m.errors).filter(path => {
    const date = path.slice(0, 10);
    return date >= from && date <= day;
  }));
  const missing = new Set();
  let currentIncomplete = [...errors].some(path => path.slice(0, 10) >= mid);
  let cur = 0, prev = 0;
  const cats = {};
  for (const e of data.flatMap(m => m.events)) {
    if (!["expense", "refund"].includes(e.status) || e.day < from || e.day > day) continue;
    const a = hkdOf(e, fx);
    if (a === null) {
      missing.add(e.currency);
      if (e.day >= mid) currentIncomplete = true;
      continue;
    }
    if (e.day >= mid) {
      cur += a;
      const c = categoryOf(e.merchant || "");
      cats[c] = (cats[c] || 0) + a;
    } else prev += a;
  }
  const top = Object.entries(cats).sort((x, y) => y[1] - x[1])[0];
  return { cur, prev, top, missing: Array.from(missing), errors: errors.size, currentIncomplete };
}

async function weeklyNotify(day, fx) {
  const now = new Date();
  if (now.getDay() !== 0 || now.getHours() < 19) return;
  const s = store();
  const flag = s.fm.joinPath(s.root, "weekly-notified.txt");
  if (s.fm.fileExists(flag) && s.fm.readString(flag).trim() === day) return;
  const t = weekTotals(day, fx);
  const n = new Notification();
  const parts = [];
  if (t.currentIncomplete) {
    n.title = "Расходы за неделю — неполные данные";
  } else {
    n.title = "Расходы за неделю: " + shortHKD(Math.round(t.cur));
    if (t.top) parts.push("Больше всего — " + t.top[0] + " (" + shortHKD(Math.round(t.top[1])) + ")");
  }
  if (t.missing.length || t.errors) {
    if (!t.currentIncomplete) parts.push("Неполные данные за прошлую неделю");
    if (t.missing.length) parts.push("Нет курса для " + t.missing.join(", "));
    if (t.errors) parts.push("Ошибок чтения в журнале — " + t.errors);
  } else if (t.prev > 0) {
    const ch = Math.round((t.cur - t.prev) / t.prev * 100);
    parts.push((ch >= 0 ? "▲ " : "▼ ") + Math.abs(ch) + "% к прошлой неделе");
  }
  n.body = parts.join(". ") || "Трат за неделю не было";
  await n.schedule();
  s.fm.writeString(flag, day);
}

// ===== MAIN =====

async function main() {
  if (config.runsInWidget) {
    const day = localDay(new Date());
    const fx = await updateFx(false);

    const mode = widgetMode(args.widgetParameter);

    Script.setWidget(
      renderWidget(
        loadPeriods(day),
        fx,
        mode
      )
    );

    try { await weeklyNotify(day, fx); } catch (_) {}

    return;
  }

  const parameter = args.shortcutParameter;

  const hasParameter =
    parameter !== null &&
    parameter !== undefined;

  const shareTexts =
    args.plainTexts || [];

  if (hasParameter || shareTexts.length) {
    const output = ingest(
      hasParameter
        ? parameter
        : shareTexts.join("\n")
    );

    Script.setShortcutOutput(output);
    return;
  }

  if (config.runsInApp) {
    cleanupTmp();
    if (args.queryParameters && args.queryParameters.view === "review") {
      await reviewMenu();
      return;
    }
    await appMenu();
    return;
  }

  Script.setShortcutOutput(
    "Нет входных данных"
  );
}

try {
  await main();
} catch (error) {
  const text =
    "SpendWidget: " +
    String(error.message || error);

  if (config.runsInWidget) {
    const w = new ListWidget();

    w.addText("Ошибка SpendWidget");
    w.addText(
      "Данные не сброшены. Открой скрипт."
    );

    Script.setWidget(w);
  } else if (config.runsInApp) {
    await message(
      "Ошибка — данные не сброшены",
      text
    );
  } else {
    throw new Error(text);
  }
}

Script.complete();
