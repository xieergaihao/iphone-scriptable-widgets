// In-memory Scriptable rendering with synthetic spending only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const script of ['SpendWidget.js', 'SpendWidget-CN.js']) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'SpendWidget', script), 'utf8');
  const labels = [];
  class Stack {
    addText(text) { labels.push(text); return {}; }
    addImage() { return {}; }
    addStack() { return new Stack(); }
    addSpacer() {} centerAlignContent() {} layoutVertically() {} setPadding() {}
  }
  const ctx = vm.createContext({
    ListWidget: Stack, Color: class {}, Size: class {},
    URLScheme: { forRunningScript: () => 'scriptable://run' },
    SFSymbol: { named: () => ({ image: {} }) },
    Font: { semiboldSystemFont() {}, systemFont() {} }
  });
  vm.runInContext(source.split('// ===== MAIN =====')[0] +
    '\n_settings = SETTINGS_DEFAULT; _merchantMap = {};', ctx);

  const currency = ctx.BASE(), day = ctx.localDay(new Date());
  const events = [
    ['Cafe', 10], ['Shop', 500], ['MTR', 400], ['Hotel', 300],
    ['Pharmacy', 200], ['Netflix', 100], ['Example', 50], ['Hotel', -30]
  ].map(([merchant, amount]) => ({
    merchant, day, currency, amountMinor: 100 * Math.abs(amount),
    status: amount < 0 ? 'refund' : 'expense'
  }));
  events.push({ ...events[0], status: 'review' }, { ...events[0], status: 'ignored' });
  const money = ctx.shortHKD;
  function render(width, errors = []) {
    labels.length = 0;
    ctx.Device = { screenSize: () => ({ width, height: 874 }) };
    ctx.renderWidget({ events, errors }, null);
    assert(labels.includes(money(1530) + (errors.length ? '*' : '')));
    assert(labels.includes('1 на проверку'));
    return labels.slice(labels.indexOf('Еда'));
  }
  const common = ['Еда', money(10), 'Покупки', money(500), 'Транспорт', money(400)];
  const compact = [...common, 'Прочее', money(620)];
  for (const width of [390, 402, 430]) {
    assert.deepEqual(render(width), [...common, 'Поездки', money(270), 'Прочее', money(350)]);
    assert.deepEqual(render(width, ['error']), [...compact, '* Неполные данные · ошибка чтения']);
  }
  assert.deepEqual(render(375), compact);
  for (const totals of [{}, { 'Еда': -5, 'Здоровье': -20 }, { 'Покупки': 4, 'Транспорт': 4, 'Поездки': 4, 'Услуги': 4 }]) {
    const rows = ctx.categoryRows(totals, 3);
    assert.equal(new Set(rows.map(([label]) => label)).size, 5);
    assert.equal(rows.reduce((sum, [, amount]) => sum + amount, 0), Object.values(totals).reduce((sum, n) => sum + n, 0));
  }
  console.log(script, 'category layout and monthly totals OK');
}
