// Run with node tests/verify-body.cjs. Synthetic data only.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const today = '2026-06-08';
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [2026, 5, 8, 12])); }
}
const snapshot = (time, record) => ({
  generatedAt: today + 'T' + time + '+08:00',
  days: { [today]: record }
});

async function check(name) {
  const src = fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
  const files = new Map(), labels = [], bars = [], actions = [2, -1];
  const manager = dir => ({
    documentsDirectory: () => dir, joinPath: (a,b) => a + '/' + b,
    fileExists: p => files.has(p), createDirectory() {}, async downloadFileFromiCloud() {},
    readString: p => files.get(p), writeString: (p,s) => files.set(p,s),
    move(a,b) { files.set(b, files.get(a)); files.delete(a); }, remove: p => files.delete(p)
  });
  const cache = 'local/BodyWidget-data-v1/google.json', cloud = 'cloud/BodyWidget-google.json';
  const data = 'local/BodyWidget-data-v1/days.json';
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
    addAction() {} addCancelAction() {} async presentAlert() {}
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
  await api.menu();
  assert.equal(files.get(data), before, 'test menu must leave saved measurements unchanged');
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
  console.log(name + ' passed: sleep, steps, preview, Google fallback, seven-day baseline and chart.');
}
(async () => {
  for (const name of ['BodyWidget/BodyWidget.js', 'Body/Тело.js']) await check(name);
})().catch(e => { console.error(e); process.exitCode = 1; });
