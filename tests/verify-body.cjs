// Run with node tests/verify-body.cjs. Synthetic data only.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const today = '2026-06-08';
class Clock extends Date {
  static now() { return new Clock().getTime(); }
  constructor(...args) { super(...(args.length ? args : [2026, 5, 8, 12])); }
}
const snapshot = (time, record) => ({
  generatedAt: today + 'T' + time + '+08:00',
  days: { [today]: record }
});

async function check(name) {
  const src = fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
  const files = new Map(), labels = [], bars = [], actions = [2, -1];
  let blockWrite = false;
  const manager = dir => ({
    documentsDirectory: () => dir, joinPath: (a,b) => a + '/' + b,
    fileExists: p => files.has(p), createDirectory() {}, async downloadFileFromiCloud() {},
    readString: p => files.get(p), writeString: (p,s) => files.set(p,s),
    move(a,b) {
      if (blockWrite && a.endsWith(".tmp")) throw new Error("move failed");
      files.set(b, files.get(a)); files.delete(a);
    }, remove: p => files.delete(p)
  });
  const cache = 'local/BodyWidget-data-v1/google.json', cloud = 'cloud/BodyWidget-google.json';
  const data = 'local/BodyWidget-data-v1/days.json';
  const pulse = 'local/BodyWidget-data-v1/apple-rhr.json';
  let response;
  class Request { async loadJSON() { if (!response) throw new Error('offline'); return response; } }
  class Stack {
    addStack() { return new Stack(); }
    addText(s) { labels.push(s); return {}; }
    addImage() { return {}; }
    layoutVertically() {} centerAlignContent() {} setPadding() {} addSpacer() {}
  }
  class DrawContext {
    setFillColor() {} fillRect() {} setTextAlignedCenter() {} setFont() {} setTextColor() {}
    drawTextInRect(s) { if (/^\d\d$/.test(s)) bars.push(s); }
    getImage() {}
  }
  class Alert {
    addAction() {} addCancelAction() {} addDestructiveAction() {} async presentAlert() { return 0; }
    async presentSheet() { return actions.shift(); }
  }
  const context = {
    FileManager: { local: () => manager('local'), iCloud: () => manager('cloud') },
    Keychain: { contains: () => true, get: () => 'mock' },
    Font: { semiboldSystemFont() {}, systemFont() {}, mediumSystemFont() {} },
    SFSymbol:{named:()=>({image:{}})}, DrawContext, Alert, Request, ListWidget: Stack, Date: Clock,
    Color: class {}, Size: class {}, Rect: class {}, args: {}, config: {}, Script: { complete() {} }
  };
  const api = await vm.runInNewContext('(async()=>{\n' + src +
    '\nreturn { unpack, ingest, googleDays, mergeGoogle, ensureGoogle, render, menu }; })()', context);
  assert.equal(api.unpack({ sleepStage: 'In Bed', sleepMin: '7:00:00' }).sleepMin, null);
  assert.equal(api.unpack({ sleepStage: 'Awake', sleepMin: '30:00' }).sleepMin, null);
  assert.equal(api.unpack({ sleepStage: 'Awake', sleepMin: '30:00\n10:00' }).sleepMin, null);
  assert.equal(api.unpack({ sleepStage: 'Awake\nDeep\nREM', sleepMin: '30:00\n40:00\n50:00' }).sleepMin, 90);
  assert.equal(api.unpack({ sleepMin: 20 }).sleepMin, 20);
  assert.equal(api.unpack({ sleepHours: 0.25 }).sleepMin, 15);
  assert.equal(api.unpack({ sleepMin: '12:00:00' }).sleepMin, 720);
  assert.equal(api.unpack({ steps: '500\n800\n500', stepsSource: 'A\nB\nA' }).steps, 1000);
  api.ingest({ steps: 1000, sleepMin: 450 });
  const before = files.get(data);
  assert.equal(api.unpack({ steps: "500\n500", stepsSource:"A" }).steps, null);
  assert.equal(api.unpack({ "шаги": "500\n500", stepsSource:"A\nB" }).steps, 500);
  assert.equal(api.unpack({ sleepStage:"清醒\n深度睡眠", sleepMin:"30:00\n60:00" }).sleepMin, 60);
  assert.equal(api.unpack({ sleepMin:"6:00:00\n6:00:00", sleepSource:"A\nA" }).sleepMin, 720);
  assert.equal(api.unpack({ steps:[500,500], stepsSource:["A", null] }).steps, null);
  assert.equal(api.unpack({ steps:[500,500], stepsSource:"" }).steps, null);
  assert.equal(api.unpack({ steps:"7 532 шаг", stepsSource:"" }).steps, 7532);
  assert.equal(api.unpack({ steps:"3454\n0" }).steps, 3454);
  assert.equal(api.unpack({ sleepMin:"30:00", sleepStage:"" }).sleepMin, null);
  assert.equal(api.unpack({ sleepMin:"30:00", sleepStage:[null] }).sleepMin, null);
  assert.equal(api.unpack({ sleepMin:"30:00", sleepStage:"InBed" }).sleepMin, null);
  assert.equal(api.unpack({ sleepMin:"30:00\n60:00", sleepStage:"REM\nDeep", sleepSource:"A" }).sleepMin, null);
  assert.equal(api.unpack({ sleepMin:"30:00\n60:00", sleepStage:"REM\nDeep", sleepSource:"A\nB" }).sleepMin, 60);
  assert.equal(api.unpack({ sleepMin:"30:00", sleepStage:"Бодрствование" }).sleepMin, null);
  assert.equal(api.unpack({ sleepMin:"30:00", sleepStage:"在床時間" }).sleepMin, null);
  api.ingest({ steps:"5000\n5000", stepsSource:"A", sleepMin:450 });
  assert.equal(files.get(data),before);
  assert.equal(api.unpack({ sleepMin:"6:00:00\n6:00:00", sleepSource:"A\nB" }).sleepMin, 360);
  assert.equal(api.unpack({ sleepMin:"6:00:00\n6:00:00", sleepSource:"A" }).sleepMin, null);
  blockWrite = true;
  assert.throws(() => api.ingest({steps:7777}), /move failed/);
  blockWrite = false;
  assert.equal(files.get(data), before);
  for (const broken of ["invalid","null","[]",'{"unknown":{}}','{"2026-06-08":null}']) {
    files.set(data, broken);
    assert.throws(() => api.ingest({steps:7777}), /остановлена/);
    assert.equal(files.get(data), broken);
  }
  for (const suffix of [".previous", ".tmp"]) {
    files.delete(data);
    files.set(data + suffix, before);
    api.ingest({steps:1000});
    assert.equal(files.get(data),before);
    files.delete(data + suffix);
  }
  await api.menu();
  assert.equal(files.get(data), before, 'test menu must leave saved measurements unchanged');
  assert(!files.has(pulse), 'test menu cannot change the last Apple sample');
  function pulseTile(value, sub, ready) {
    labels.length = bars.length = 0;
    api.render();
    const i = labels.indexOf('Пульс');
    assert.deepEqual(labels.slice(i, i + 3), ['Пульс', value + ' уд', sub]);
    const score = labels.indexOf('готовность ');
    assert.equal(score === -1 ? null : labels[score + 1], ready === null ? null : String(ready));
  }
  const legacy = JSON.stringify({
    [today]: { restingHR: 54, updatedAt: new Clock().toISOString() },
    '2026-06-06': { restingHR: 105 },
    '2026-06-07': { restingHR: 60, restingHRDay: '2026-06-07' }
  });
  files.set(data, legacy);
  pulseTile(54, 'без даты', null);
  assert(labels.includes('нет данных за сегодня'), 'old sync time does not date an undated pulse');
  assert.equal(files.get(data), legacy, 'render must not rewrite legacy history');
  assert.match(api.ingest({ restingHR: '63 уд/мин' }), /63.*без даты/);
  assert.deepEqual(JSON.parse(files.get(pulse)), { restingHR: 63 });
  api.ingest({ restingHR: 63 });
  assert.equal(files.get(data), legacy, 'a pulse alone never refreshes the day');
  pulseTile(63, 'без даты', null);
  api.ingest({ restingHR: 70, steps: 950, sleepMin: 450 });
  assert.equal(JSON.parse(files.get(data))[today].steps, 950);
  assert.equal(JSON.parse(files.get(data))[today].restingHR, 54, 'legacy values survive updates to steps');
  pulseTile(70, 'без даты', 91); // Only sleep contributes.
  api.ingest({ restingHR: 60, restingHRDay: today });
  const dated = files.get(data);
  api.ingest({ restingHR: 87 });
  api.ingest({ restingHR: 88, restingHRDay: '2026-06-07' });
  assert.equal(files.get(data), dated, 'an unverified or older pulse cannot replace a dated one');
  pulseTile(60, '=  к 7д', 84); // Equal values on two verified days count. Legacy 105 does not.
  const datedGoogle = snapshot('07:00', { restingHR: 64 });
  files.set(cache, JSON.stringify(datedGoogle));
  pulseTile(64, '↑ 4 к 7д', 64);
  assert.equal(files.get(data), dated);
  files.set(data, before);
  files.set(cache, JSON.stringify({ generatedAt: datedGoogle.generatedAt, days: {
    '2026-06-07': { restingHR: 54 }
  }}));
  pulseTile(87, 'без даты', 91); // A fresh Google sync may contain only yesterday's pulse.
  actions.push(3, -1);
  await api.menu();
  assert.deepEqual(JSON.parse(files.get(pulse)), {});
  assert.deepEqual(JSON.parse(files.get(data)), {});
  files.set(data, before);
  labels.length = bars.length = 0;
  const old = snapshot('08:00', { steps: 300 });
  const current = snapshot('09:00', { steps: 900, sleepMin: 422, restingHR: 62, hrv: 42, tempDev: 'bad' });
  files.set(cache, JSON.stringify(old));
  files.set(cloud, JSON.stringify(current));
  await api.ensureGoogle();
  const merged = JSON.parse(before);
  assert.equal(api.mergeGoogle(merged), current.generatedAt);
  assert.equal(merged[today].sleepMin, 422);
  assert.equal(merged[today].steps, 1000);
  assert.equal(merged[today].hrv, 42);
  assert.equal(merged[today].tempDev, undefined);
  response = snapshot('10:00', { hrv: 40, sleepMin: 400, steps: 1200 });
  response.days['2026-06-01'] = { hrv: 32, sleepMin: 360 };
  blockWrite = true;
  await api.ensureGoogle();
  assert.equal(files.get(cache), JSON.stringify(old), 'interrupted cache replacement keeps last good snapshot');
  blockWrite = false;
  await api.ensureGoogle();
  response = old;
  await api.ensureGoogle();
  assert.equal(api.googleDays().days[today].steps, 1200, 'older response cannot replace cache');
  files.set(cloud, 'broken');
  api.render();
  assert(labels.includes('↑ 25% к 7д'), 'comparison must include the seventh preceding day');
  assert.deepEqual(bars, ['02','03','04','05','06','07','08']);
  files.set(cache, 'broken');
  files.set(cloud, JSON.stringify(current));
  assert.equal(api.googleDays().generatedAt, current.generatedAt);
  files.delete(cloud);
  assert.equal(api.googleDays(), null);
  // Same three lines even at the goal, with no history writes or summing across providers.
  const settings = 'local/BodyWidget-data-v1/settings.json';
  function checkSteps(title, value, detail) {
    const saved = [...files];
    labels.length = 0;
    api.render();
    const i = labels.findIndex(t => t.startsWith('Шаги'));
    assert(i >= 0);
    assert.deepEqual(labels.slice(i, i + 3).map(t => t.replace(/[\u00a0\u202f]/g, ' ')),
      [title, value, detail]);
    assert.equal(labels.length - i, 4, 'the step tile still shares one row with three metrics and a footer below');
    assert.deepEqual([...files], saved);
  }
  files.delete(cache);
  files.set(data, JSON.stringify({ '2026-06-07': { steps: 12000 } }));
  checkSteps('Шаги', '—', 'нет данных');
  for (const steps of [-1, 200000, 12.5, null]) {
    files.set(cache, JSON.stringify(snapshot('09:00', { steps })));
    checkSteps('Шаги', '—', 'нет данных');
  }
  files.delete(cache);
  api.ingest({steps: 0});
  checkSteps('Шаги · 0%', '0', 'ещё 8 000');
  api.ingest({steps: 7999});
  checkSteps('Шаги · 99%', '7 999', 'ещё 1');
  api.ingest({steps: 8000});
  checkSteps('Шаги · 100%', '8 000', 'цель взята');
  files.set(cache, JSON.stringify({
    generatedAt: new Clock(2026, 5, 8, 8, 59).toISOString(),
    days: { [today]: { steps: 9200, sleepMin: 420 } }
  }));
  checkSteps('Шаги · 100%', '9 200', 'сверх 1 200');
  assert(labels.includes('Google · >3 ч'), 'the age warning remains visible for old Google samples');
  files.set(settings, JSON.stringify({ stepsGoal: 10000 }));
  checkSteps('Шаги · 92%', '9 200', 'ещё 800');
  files.set(settings, JSON.stringify({ stepsGoal: 0 }));
  checkSteps('Шаги', '9 200', 'без цели');
  console.log(name + ' passed: sleep, steps and goal, preview, dated and undated heart rate, recovery, Google fallback, seven-day baseline and chart.');
}
(async () => {
  for (const name of ['BodyWidget/BodyWidget.js', 'Body/Тело.js']) await check(name);
})().catch(e => { console.error(e); process.exitCode = 1; });
