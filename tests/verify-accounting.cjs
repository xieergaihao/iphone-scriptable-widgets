const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../SpendWidget/SpendWidget.js'), 'utf8');
const day = '2027-01-03'; // Sunday, crossing a month and year boundary

function setup() {
  const files = new Map(), directories = new Set(), notifications = [];
  const fm = {
    documentsDirectory: () => '/docs',
    joinPath: (a, b) => a + '/' + b,
    createDirectory: p => directories.add(p),
    fileExists: p => files.has(p) || directories.has(p),
    isDirectory: p => directories.has(p),
    writeString: (p, str) => files.set(p, str),
    readString: p => files.get(p),
    remove: p => files.delete(p),
    move(a, b) {
      assert(files.has(a) && !files.has(b));
      files.set(b, files.get(a));
      files.delete(a);
    },
    listContents: p => [...directories, ...files.keys()]
      .filter(x => path.dirname(x) === p).map(x => path.basename(x))
  };
  let id = 0;
  const ctx = vm.createContext({
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [day + 'T20:00:00'])); }
    },
    Notification: class { async schedule() { notifications.push(this); } },
    FileManager: { local: () => fm },
    Color: class {},
    UUID: { string: () => 'test-' + ++id }
  });
  vm.runInContext(source.split('// ===== MAIN =====')[0], ctx);
  const pay = (when, amount = 'HKD 10') => {
    const e = ctx.createEvent({ source: 'Mox', raw: 'You spent ' + amount + ' at Test Cafe' }, new Date(when));
    ctx.saveEvent(e);
    return e;
  };
  return { ctx, pay, fm, notifications };
}

test('A corrected refund does not reactivate a duplicate across midnight', () => {
  const { ctx, pay } = setup();
  const first = pay('2026-12-31T23:59:40');
  const next = pay('2027-01-01T00:00:05');
  const status = () => ctx.loadMonth(day).events.find(e => e.id === next.id).status;
  assert.equal(status(), 'review');
  ctx.saveOverride(first, { status: 'refund', confirmed: true });
  assert.equal(status(), 'review');
  assert.equal(ctx.weekTotals(day, null).cur, -10);
  ctx.saveOverride(next, { status: 'expense', confirmed: true });
  assert.equal(status(), 'expense');
  assert.equal(ctx.weekTotals(day, null).cur, 0);
  pay('2027-01-01T00:03:00');
  assert.equal(ctx.weekTotals(day, null).cur, 10);
});

test('Bulk cleanup leaves ambiguous Octopus amounts, refunds and unresolved purchases for review', async () => {
  const { ctx, pay } = setup();
  const raws = ['HK$12 for MTR. HK$9 for Bus.', 'Refund HK$100', 'Octopus · MTR'];
  for (const raw of raws) {
    const e = pay(day + 'T09:00:00');
    ctx.saveEvent({ ...e, source: 'Octopus', raw, status: 'review', amountMinor: null });
  }
  let calls = 0;
  ctx.choose = async (_title, _text, options) => {
    if (calls++) return -1;
    assert.match(options[0], /Исключить.*\(1\)/);
    return 0;
  };
  await ctx.reviewMenu();
  assert.deepEqual(Array.from(ctx.reviewQueue(day), e => e.raw).sort(), raws.slice(0, 2).sort());
});

test('Missing exchange rate cannot produce a zero-spending notification', async () => {
  const { ctx, pay, notifications } = setup();
  pay(day + 'T10:00:00', 'USD 20');
  await ctx.weeklyNotify(day, null);
  const [n] = notifications;
  assert.match(n.title, /неполные данные/i);
  assert.match(n.body, /USD/);
  assert.doesNotMatch(n.title + n.body, /HK\$ 0|не было|%/);
});

test('A damaged record is reported once across the month boundary, older errors are excluded', async () => {
  const { ctx, pay, fm, notifications } = setup();
  for (const date of ['2026-12-31', '2026-12-09']) {
    pay(date + 'T10:00:00');
    fm.writeString(ctx.dayDirectory(date) + '/bad.event.json', '{');
  }
  await ctx.weeklyNotify(day, null);
  assert.match(notifications[0].title, /неполные данные/i);
  assert.match(notifications[0].body, /чтения.*1/);
});

test('An incomplete prior week suppresses comparison but keeps the current total', async () => {
  const { ctx, pay, notifications } = setup();
  pay('2026-12-22T12:00:00', 'USD 10');
  pay('2026-12-23T12:00:00');
  pay(day + 'T12:00:00');
  await ctx.weeklyNotify(day, null);
  assert.match(notifications[0].title, /HK\$ 10/);
  assert.match(notifications[0].body, /прошлую неделю/);
  assert.doesNotMatch(notifications[0].body, /%/);
});

test('Complete weekly totals include FX and refunds, compare both periods and notify once', async () => {
  const { ctx, pay, notifications } = setup();
  const fx = { rates: { USD: 0.125, JPY: 20 } };
  pay('2026-12-20T12:00:00', 'HKD 999');
  pay('2026-12-21T12:00:00', 'HKD 10');
  pay('2026-12-27T12:00:00', 'HKD 20');
  pay('2026-12-28T12:00:00', 'USD 10');
  pay('2027-01-01T12:00:00', 'JPY 100');
  ctx.saveOverride(pay(day + 'T12:00:00'), { status: 'refund', confirmed: true });
  const summary = ctx.hkdSummary(ctx.loadPeriods(day).events, day, fx);
  assert.equal(summary.sums.today, -10);
  assert.equal(summary.sums.week, 75);
  assert.equal(summary.sums.month, -5);
  assert.equal(ctx.weekTotals(day, fx).prev, 30);
  await ctx.weeklyNotify(day, fx);
  await ctx.weeklyNotify(day, fx);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /HK\$ 75/);
  assert.match(notifications[0].body, /150%/);
});

test('Manual amount defaults to base currency, preserving existing transaction currency', async () => {
  const { ctx } = setup();
  ctx.saveSettings({ base: 'CNY' });
  const fields = [];
  ctx.choose = async () => 0;
  ctx.Alert = class {
    addTextField(label, value) { if (label === 'Валюта') fields.push(value); }
    addAction() {}
    addCancelAction() {}
    async presentAlert() { return -1; }
  };
  await ctx.manualEntry();
  await ctx.manualEntry({ currency: 'USD', amountMinor: 100 });
  assert.deepEqual(fields, ['CNY', 'USD']);
});

const sample = {
  origin: 'notification', status: 'expense', source: 'Mox',
  merchant: 'Test Cafe', amountMinor: 1000, currency: 'HKD',
  raw: 'You spent HKD 10 at Test Cafe', confirmed: false, day
};
function purchase(seconds, props = {}) {
  return {
    ...sample, id: 'id-' + seconds,
    receivedAt: new Date(Date.parse(day + 'T10:00:00') + seconds * 1000).toISOString(),
    ...props
  };
}

test('Repeated copies and quick retries do not fill the queue or change source records', () => {
  const { ctx, pay, fm } = setup();
  const first = pay(day + 'T10:00:00');
  const copy = ctx.dayDirectory(day) + '/copy.event.json';
  fm.writeString(copy, JSON.stringify(first));
  const next = pay(day + 'T10:00:03');
  const events = ctx.loadMonth(day).events;
  assert.equal(events.length, 2);
  assert.equal(events[1].status, 'ignored');
  assert.equal(events[1].duplicateOf, first.id);
  assert.equal(events[1].duplicateReason, 'retry');
  assert.equal(ctx.reviewQueue(day).length, 0);
  assert.equal(ctx.weekTotals(day, null).cur, 10);
  assert.equal(fm.listContents(ctx.dayDirectory(day)).length, 3);
  assert.equal(JSON.parse(fm.readString(ctx.dayDirectory(day) + '/' + next.id + '.event.json')).status, 'expense');
  ctx.saveOverride(next, { status: 'expense', confirmed: true });
  assert.equal(ctx.weekTotals(day, null).cur, 20);
});

test('A transaction ID identifies a replay only within its own provider and purchase type', () => {
  const { ctx } = setup();
  const events = ctx.resolveDuplicates([
    purchase(0, { transactionId: 'tx-a' }),
    purchase(2, { transactionId: 'tx-b' }),
    purchase(480, { transactionId: 'tx-a' }),
    purchase(490, { transactionId: 'tx-a', source: 'PayMe' }),
    purchase(510, { transactionId: 'tx-a', status: 'review', raw: 'Refund HKD 10' }),
    purchase(540, { transactionId: 'tx-a', status: 'review', raw: 'Refund HKD 10' }),
    purchase(610, { transactionId: 'tx-a', amountMinor: 1100 })
  ]);
  assert.deepEqual(Array.from(events, e => e.status),
    ['expense', 'expense', 'ignored', 'expense', 'review', 'ignored', 'review']);
  assert.equal(events[2].duplicateReason, 'transactionId');
  assert.equal(events[2].duplicateOf, events[0].id);
});

test('Mox, Wallet, PayMe, Alipay and Octopus pairs count once and retain one review item', () => {
  const { ctx } = setup();
  ctx.saveSettings({ alipay: 'parse' });
  for (const [one, two] of [
    [{ source: 'Mox', message: 'You spent HKD 10 at Test Cafe' }, { card: 'Mox', amount: 10, merchant: 'TEST-CAFE' }],
    [{ source: 'PayMe', message: 'You paid HK$10 to Test Cafe.' }, { source: 'Mox', message: 'You spent HKD 10 at Test Cafe' }],
    [{ source: 'Mox', message: 'You spent CNY 10 at 全家' }, { source: 'Alipay', message: '你在全家消费了¥10.00' }],
    [{ source: 'Octopus', message: 'HK$10.00 for MTR' }, { source: 'Wallet', amount: 10, card: 'Octopus', merchant: 'MTR' }]
  ]) {
    for (const inputs of [[one, two], [two, one]]) {
      const events = inputs.map((input, i) =>
        ctx.createEvent(ctx.unpackInput(input), new Date(day + 'T10:00:0' + i)));
      const resolved = ctx.resolveDuplicates(events);
      assert.deepEqual(Array.from(resolved, e => e.status), ['expense', 'review']);
      assert.equal(resolved[1].duplicateOf, resolved[0].id);
      assert.equal(events[1].status, 'expense');
    }
  }
});

test('A burst across three sources creates one review, not three charges', () => {
  const { ctx } = setup();
  const result = ctx.resolveDuplicates([
    purchase(0), purchase(25, { source: 'Wallet' }), purchase(50, { source: 'PayMe' }),
    purchase(80, { source: 'Wallet' }), purchase(121, { source: 'Wallet' })
  ]);
  assert.deepEqual(Array.from(result, e => e.status), ['expense', 'review', 'ignored', 'ignored', 'expense']);
  assert.equal(result[1].duplicateReason, 'crossSource');
  assert.equal(result[2].duplicateReason, 'additional');
  assert.equal(result[3].duplicateOf, result[0].id);
});

test('Different merchants, currencies, manual and confirmed payments remain independent', () => {
  const { ctx } = setup();
  const result = ctx.resolveDuplicates([
    purchase(0), purchase(1, { merchant: 'Other Cafe' }), purchase(2, { currency: 'USD' }),
    purchase(3, { origin: 'manual' }), purchase(4, { confirmed: true }),
    purchase(5, { source: 'Alipay', merchant: 'Alipay', raw: '10元' }),
    purchase(6, { source: 'WeChat', merchant: 'WeChat', raw: '10元' }),
    purchase(7, { source: 'Alipay', merchant: 'Alipay', raw: '支付成功 10元' })
  ]);
  assert(result.every(e => e.status === 'expense'));
  const unclear = { status: 'review', raw: 'Refund HKD 50', merchant: undefined };
  const refunds = ctx.resolveDuplicates([purchase(0, unclear), purchase(1, unclear)]);
  assert(refunds.every(e => e.status === 'review'));
  for (const merchant of ['Transport', 'Train', 'MTR', 'Alipay']) {
    const pair = ctx.resolveDuplicates([purchase(0, { merchant }), purchase(2, { merchant })]);
    assert.equal(pair[1].status, 'review');
  }
});

test('Window uses actual elapsed time for mixed ISO offsets and includes exactly 120 seconds', () => {
  const { ctx } = setup();
  const events = ctx.resolveDuplicates([
    purchase(0, { receivedAt: '2027-01-03T08:00:00+08:00' }),
    purchase(1, { receivedAt: '2027-01-03T00:02:00Z' }),
    purchase(2, { receivedAt: '2027-01-03T00:02:01Z', raw: 'You spent HKD 10.00 at Test Cafe' })
  ]);
  assert.deepEqual(Array.from(events, e => e.status), ['expense', 'review', 'expense']);
  assert.equal(events[1].duplicateOf, 'id-0');
});

test('Legacy corrections retain the original matching key and a confirmed repeat is still payable', () => {
  const { ctx, pay } = setup();
  const first = pay('2026-12-31T23:59:50');
  const next = pay('2027-01-01T00:00:20');
  delete first.duplicateKey;
  ctx.saveEvent(first);
  ctx.saveOverride(first, { status: 'refund', currency: 'USD', merchant: 'Corrected', confirmed: true });
  const original = ctx.loadMonth('2026-12-31').events[0];
  assert.equal(original.confirmed, true);
  assert.equal(original.duplicateKey, next.duplicateKey);
  assert.equal(ctx.loadMonth(day).events[0].status, 'review');
  ctx.saveOverride(next, { status: 'expense', confirmed: true });
  assert.equal(ctx.loadMonth(day).events[0].status, 'expense');
});

test('On-device audit is read only, separates charged pairs, held pairs and retries', async () => {
  const { ctx, pay, fm } = setup();
  const first = pay('2026-12-31T23:59:50');
  pay('2027-01-01T00:00:05');
  pay(day + 'T10:00:00');
  pay(day + 'T10:00:03');
  pay(day + 'T10:05:00');
  const other = pay(day + 'T10:05:40');
  ctx.saveEvent({ ...other, source: 'Wallet', merchant: 'Different name', duplicateKey: null });
  for (const fn of ['writeString','move','remove']) fm[fn] = () => assert.fail('Audit attempted ' + fn);
  const a = ctx.auditHistory();
  assert.equal(a.errors, 0);
  assert.equal(a.months.length, 2);
  assert.equal(a.counts.expenses, 4);
  assert.equal(a.counts.held, 1);
  assert.equal(a.counts.skipped, 1);
  assert.equal(a.pairs.length, 2);
  assert(a.pairs.every(pair => pair.every(e => e.status === 'expense')));
  assert.equal(a.flagged[0][0].id, first.id);
  assert.equal(a.breakdown[0][1], 1);
  assert.equal(ctx.clockTime(first), '23:59');
  const rows = [];
  ctx.UITable = class { addRow(r) { rows.push(r); } async present(){} };
  ctx.UITableRow = class { addText(title, subtitle) { Object.assign(this, {title, subtitle}); }};
  await ctx.showAudit();
  assert(rows.some(r => r.title.includes('Обе операции учтены · 2')));
});

test('A failed move does not undo a previously excluded transaction', () => {
  const { ctx, pay, fm } = setup();
  const e = pay(day + 'T10:00:00');
  ctx.saveOverride(e, { status: 'ignored', confirmed: true });
  const move = fm.move;
  fm.move = (a,b) => { if (a.endsWith('.tmp')) throw Error('disk'); move(a,b); };
  assert.throws(() => ctx.saveOverride(e, { status: 'expense' }), /disk/);
  assert.equal(ctx.loadMonth(day).events[0].status,'ignored');
  const path = ctx.overridePath(e);
  move(path, path + '.previous');
  assert.equal(ctx.loadMonth(day).events[0].status,'ignored');
});

test('Historical OTP redaction, service notices and malformed Wallet amounts', () => {
  const {ctx, pay, fm} = setup();
  const e = pay(day + 'T10:00:00');
  ctx.saveEvent({...e, raw:'Your one-time password is 999999', status:'ignored'});
  const promo = pay(day + 'T11:00:00');
  ctx.saveEvent({...promo, raw:'Claim your HK$10 voucher', status:'review', amountMinor:null});
  const mistake = pay(day + 'T12:00:00');
  ctx.saveEvent({...mistake, source:'Octopus', raw:'Octopus · HK$12,40 · Train', reason:'Транзакция Wallet (Octopus)'});
  const data = ctx.loadMonth(day);
  assert.equal(data.errors.length,0);
  assert(!JSON.stringify(data.events).includes('999999'));
  assert(fm.readString(ctx.dayDirectory(day)+'/'+e.id+'.event.json').includes('999999'));
  assert.equal(ctx.reviewQueue(day).length,0);
  assert.equal(ctx.auditHistory().anomalies.length,1);
});

test('Empty legacy notices and OTP leave the queue without changing data or hiding payments', () => {
  const {ctx, fm} = setup();
  const messages = ['Notification', '[object Object]', 'Новое уведомление', 'Your sign-in code is 1234',
    'OK', 'Payment HKD 12.50 pending', 'Notification: your refund', 'Notification', 'Notification'];
  const events = messages.map((raw, i) => {
    const e = ctx.createEvent({source:'Mox',raw:'Unknown'}, new Date(day+'T11:0'+i+':00'));
    Object.assign(e, {raw, status:'review', confirmed:i === 7, amountMinor:i === 8 ? 1200 : null});
    if (i === 8) e.currency = 'HKD';
    ctx.saveEvent(e);
    return e;
  });
  const contents = e => fm.readString(ctx.dayDirectory(day)+'/'+e.id+'.event.json');
  const before = events.map(contents);
  const data = ctx.loadMonth(day);
  assert.equal(data.errors.length,0);
  assert.equal(data.events.length,events.length);
  assert.deepEqual(Array.from(ctx.reviewQueue(day), e => e.id).sort(), events.slice(5).map(e => e.id).sort());
  assert(!JSON.stringify(data.events).includes('1234'));
  assert.deepEqual(events.map(contents),before);
});

test('MTR and Train both represent a possible Octopus rail double charge', () => {
  const {ctx} = setup();
  const inputs = [{source:'Octopus', message:'HK$18.40 for Train'}, {card:'Octopus',merchant:'MTR',amount:'HK$18.40'}];
  const result = ctx.resolveDuplicates(inputs.map((v,i) => ctx.createEvent(ctx.unpackInput(v),new Date(day+'T11:00:0'+i))));
  assert.deepEqual(Array.from(result, e => e.status), ['expense','review']);
  assert.equal(ctx.hkdSummary(result, day, null).sums.today, 18.4);
});

test('An unnamed Wallet fare alongside Octopus does not double the total in either order', () => {
  const {ctx} = setup();
  const one = {source:'Octopus', message:'HK$10.00 for Train'};
  const two = {source:'Wallet', card:'Octopus', amount:'HK$10', merchant:''};
  for (const pair of [[one,two],[two,one]]) {
    const all = pair.map((x,i) => ctx.createEvent(ctx.unpackInput(x),new Date(day+'T11:00:0'+i)));
    const result = ctx.resolveDuplicates(all);
    assert.equal(result[1].status,'review');
    assert.equal(ctx.hkdSummary(result,day,null).sums.today,10);
    all[0].transactionId = 'a';
    all[1].transactionId = 'b';
    assert.equal(ctx.hkdSummary(ctx.resolveDuplicates(all),day,null).sums.today,20);
  }
});

test('Wallet status in title, blank amount with bank message and duplicate confirmation', async () => {
  const {ctx, pay} = setup();
  const parse = obj => ctx.parseNotification(ctx.unpackInput(obj));
  assert.equal(parse({source:'Wallet',card:'Octopus',amount:10,merchant:'MTR',title:'Payment declined'}).status,'ignored');
  assert.equal(parse({source:'Mox',amount:'',message:'You spent HKD 20 at Cafe'}).amountMinor,2000);
  const one = pay(day + 'T10:00:00');
  ctx.saveEvent({...one,transactionId:'same'});
  const second = {...one,id:'second',status:'review',transactionId:'same',duplicateKey:null,raw:'Purchase HKD 10'};
  ctx.saveEvent(second);
  const alerts = [];
  ctx.choose = async (title, msg, options) => { alerts.push({title,msg,options}); return alerts.length === 1 ? 0 : -1; };
  ctx.Alert = class {
    addTextField(){} addAction(){} addCancelAction(){} async presentAlert(){return 0;}
    textFieldValue(i){return ['10','HKD','Test Cafe'][i];}
  };
  await ctx.manualEntry(second);
  assert.equal(alerts[1].title, 'Возможный повтор');
  assert.equal(alerts[1].options[0], 'Да, учесть отдельно');
  assert.equal(ctx.weekTotals(day,null).cur,10);
});

test('Local archive is reversible across months, preserves overrides and never copies payment details', () => {
  const {ctx, fm} = setup();
  const ids = arr => Array.from(arr, e => e.id).sort();
  const add = (sec, raw, patch = {}, source = 'Mox') => {
    const stamp = new Date(Date.parse(day+'T10:00:00') + sec * 1000);
    const e = {...ctx.createEvent({source, raw}, stamp), ...patch};
    ctx.saveEvent(e); return e;
  };
  const junk = [add(-345600,'New notification',{status:'review'}), add(1,'New device login',{status:'review'}),
    add(2,'Your verification code is 865493'), add(3,'Card payment declined HKD 847.29'), add(4,'Balance: HKD 841.39')];
  add(5,'New notification',{confirmed:true});
  add(6,'New notification',{editedAt:new Date().toISOString()});
  add(7,'New notification',{origin:'manual'});
  const overridden = add(8,'New notification');
  fm.writeString(ctx.overridePath(overridden), '{"status":"ignored"}');
  add(9,'Transfer HKD 99 pending');
  add(10,'Refund HKD 99');
  add(11,'你有一笔15.48元的支出',{},'Alipay');
  const raw = 'You spent HKD 541.93 at Test Cafe';
  add(20,raw);
  const retry = add(23,raw);
  add(55,raw); // ambiguous, outside 10-second retry window
  add(300,raw,{transactionId:'secret-ref'});
  const copy = add(900,raw,{transactionId:'secret-ref'});
  add(910,raw.replace('541.93','57.41'),{transactionId:'secret-ref'});
  add(920,raw,{transactionId:'different-ref'});
  const root = ctx.store().root, original = new Map();
  for (const d of fm.listContents(root)) for (const f of fm.listContents(root+'/'+d))
    original.set(root+'/'+d+'/'+f, fm.readString(root+'/'+d+'/'+f));
  const events = () => [day,junk[0].day].flatMap(d => ctx.loadMonth(d).events);
  const booked = () => ids(events().filter(e => ['expense','refund'].includes(e.status)));
  const active = booked(), all = ids(events());
  const writes = [], write = fm.writeString;
  fm.writeString = (p,s) => { writes.push(s); write(p,s); };
  const p = ctx.cleanupPlan();
  assert.equal(p.errors,0); assert.equal(p.archived,0); assert.equal(writes.length,0);
  assert.deepEqual(ids(p.junk),ids(junk)); assert.deepEqual(ids(p.copies),ids([retry,copy]));
  ctx.applyCleanup(p);
  assert(writes.length > 0);
  assert.doesNotMatch(writes.join(''), /865493|841\.39|541\.93|54193|847\.29|Test Cafe|secret-ref|amountMinor|verification code|payment declined|\braw\b/i);
  const hidden = ids([...junk,retry,copy]);
  assert.equal(ctx.cleanupPlan().archived,hidden.length);
  assert.deepEqual(ids(events()),all.filter(id => !hidden.includes(id)));
  assert.deepEqual(booked(),active);
  for (const [name,s] of original) assert.equal(fm.readString(name),s);
  const newer = add(1200,'You spent HKD 15 at Another Cafe');
  ctx.restoreCleanup();
  assert.equal(ctx.cleanupPlan().archived,0);
  assert.deepEqual(ids(events()),[...all,newer.id].sort());
  assert.deepEqual(booked(),[...active,newer.id].sort());
});

test('A failed archive replacement leaves the previous index and journal intact', () => {
  const {ctx, fm, pay} = setup();
  const notice = sec => ctx.saveEvent(ctx.createEvent({source:'Mox',raw:'New notification'},new Date(day+'T11:00:0'+sec)));
  pay(day+'T10:00:00'); notice(1);
  ctx.applyCleanup(ctx.cleanupPlan());
  notice(2);
  const before = JSON.stringify(ctx.loadMonth(day)), move = fm.move;
  fm.move = (a,b) => { if (a.endsWith('.tmp')) throw Error('disk'); move(a,b); };
  assert.throws(() => ctx.applyCleanup(ctx.cleanupPlan()));
  assert.equal(ctx.cleanupPlan().archived,1);
  assert.equal(JSON.stringify(ctx.loadMonth(day)),before);
  assert.equal(ctx.weekTotals(day,null).cur,10);
});

test('Successful Mox deposits stay in the journal without hiding transfers, refunds or fees', () => {
  const {ctx} = setup();
  const raw = '💰 You have successfully placed a 6-month time deposit of HKD 120.00 with auto-renewal. Check your Time Deposit Advice for details.';
  const event = (text) => ctx.createEvent({source:'Mox',raw:text},new Date(day+'T11:10:00'));
  const e = event(raw);
  assert.equal(e.status,'ignored');
  ctx.saveEvent({...e,status:'review'});
  assert.equal(ctx.loadMonth(day).events[0].status,'ignored');
  assert.equal(ctx.cleanupPlan().junk.length,0);
  for (const text of [raw+' Fee HKD 5', 'Refund HKD 5', 'You transferred HKD 7 to Test',raw+' Payment declined']) {
    const item=event(text);
    assert.notEqual(item.reason,'Открытие вклада');
    assert.equal(ctx.isJunk(item),false);
  }
});

test('A stale preview cannot archive a changed queue or a broken journal', () => {
  const {ctx, fm} = setup();
  const e = ctx.createEvent({source:'Mox',raw:'New notification'},new Date(day+'T10:00:00'));
  ctx.saveEvent(e);
  const p = ctx.cleanupPlan();
  ctx.saveOverride(e,{confirmed:true});
  assert.throws(()=>ctx.applyCleanup(p));
  fm.writeString(ctx.dayDirectory(day)+'/broken.event.json','{');
  assert.throws(()=>ctx.applyCleanup(ctx.cleanupPlan()));
  assert.equal(ctx.cleanupPlan().archived,0);
});

test('Only empty legacy Octopus Wallet payloads can be hidden', () => {
  const {ctx} = setup();
  const check = (patch, src='Octopus') => ctx.isEmptyWalletJSON(JSON.stringify({amount:'',card:'',merchant:'',...patch}),src);
  assert(check({})); assert(check({source:'Octopus'},'Unknown')); assert(check({amount:'  ',message:''}));
  for(const patch of [{source:'Mox'}, {amount:'0'}, {amount:0}, {amount:'HKD 7'}, {card:'Train'}, {merchant:'Cafe'},
    {message:'Transfer'}, {transactionId:'abc'}, {details:{fee:2}}, {currency:'HKD'}]) assert(!check(patch));
  assert(!check({},'Mox'));
  for(const v of ['{}','[{}]','{','null','not JSON',null]) assert.equal(ctx.isEmptyWalletJSON(v,'Octopus'),false);
});

test('Mox administrative notices do not hide movements, deposits, fees or mixed messages', () => {
  const {ctx} = setup();
  const notices = ['You haven’t changed your passcode in months', 'Mox Invest monthly statement is ready',
    'Upgrade your app now. Tap here for details', 'Watch out for fake staff and phishing messages',
    'Scheduled maintenance of FPS services', 'FPS services temporarily unavailable', 'Discover Money Safe',
    'Please update your profile', 'Upload supporting documents', 'Pick your cashback category',
    'Apply for Mox Credit', 'A new payment recipient has been registered', 'Bonus interest rate for Deposit Mission'];
  for (const msg of notices) {
    assert.equal(ctx.moxService(msg),true,msg);
    for(const extra of ['You received money','Transfer sent','A time deposit was opened','Your fee was waived',
      'Refund processed','Payment completed','You spent HKD 10','到账','Комиссия списана'])
      assert.equal(ctx.moxService(msg+'. '+extra),false,msg+' / '+extra);
  }
  for(const msg of ['Tap here', 'Mox Credit', 'Your Deposit Mission', 'Credit of HKD 30. Tap here', 'Money Safe HK$12.50',
    'Money Safe withdrawal', 'Mox Invest monthly statement is ready, deposit matured', 'Update your profile. Commission due'])
    assert.equal(ctx.moxService(msg),false,msg);
});

test('Mox transfers and term maturity stay in the journal while real card purchases are protected', () => {
  const {ctx} = setup();
  const messages = ['💸 You transferred HKD10.99 to Demo successfully.', '💰❤️ TEST*** sent HKD35 to you!', '⏳ Your 6-month time deposit has matured. We have transferred the funds.'];
  for(const raw of messages){
    const e = ctx.createEvent({source:'Mox',raw},new Date(day+'T11:10:00'));
    assert.equal(e.status,'ignored',raw);
    assert.equal(ctx.isJunk(e),false);
    ctx.saveEvent({...e,status:'review'});
    for (const text of [raw+' Refund received',raw+' Fee charged',raw+' You spent HKD 8 at Market'])
      assert.equal(ctx.bankMovement('Mox',text),null);
  }
  assert.equal(ctx.loadMonth(day).events.length,3);
  assert.equal(ctx.reviewQueue(day).length,0);
  const e=ctx.createEvent({source:'Octopus',raw:JSON.stringify({amount:'',source:'Octopus',card:'',merchant:''})},new Date(day+'T10:00:00'));
  ctx.saveEvent({...e,status:'review'});
  assert.equal(ctx.cleanupPlan().junk.length,1);
});

test('Only a settled Mox credit with a unique prior purchase can be subtracted once', () => {
  const {ctx,pay}=setup();
  const purchase=pay('2026-12-30T10:00:00','HKD 30');
  const goods=(raw,time='11:00:00')=>{
    const e=ctx.createEvent({source:'Mox',raw},new Date(day+'T'+time));
    ctx.saveEvent(e);return e;
  };
  const credit=goods('You got HKD30.00 refund from Test Cafe\\. Any doubt call 000000.');
  const noPair=goods('You got USD30 refund from Test Cafe.','12:00:00');
  const other=goods('You got HKD30 refund from Another Cafe.','13:00:00');
  const plan=ctx.creditPlan(ctx.cleanupPlan());
  assert.equal(plan.matched.length,1);
  assert.equal(plan.matched[0].purchase.id,purchase.id);
  assert.equal(plan.matched[0].e.id,credit.id);
  assert.equal(plan.matched[0].credit.merchant,'Test Cafe');
  assert.equal(plan.unmatched.length,2);
  assert.equal(ctx.applyCredits(plan.matched,true),1);
  assert.equal(ctx.loadMonth(day).events.find(x=>x.id===credit.id).matchedExpense,purchase.id);
  assert.throws(()=>ctx.applyCredits(plan.matched,true));
  assert.equal(ctx.weekTotals(day,null).cur,0);
  const more=ctx.creditPlan(ctx.cleanupPlan());
  assert.equal(ctx.applyCredits(more.unmatched,false),2);
  assert.equal(ctx.reviewQueue(day).length,0);
  assert.equal(ctx.loadMonth(day).events.length,3);
  assert.equal(ctx.weekTotals(day,null).cur,0);
});

test('Repeated or ambiguous Mox credits do not reduce expenses', () => {
  const {ctx,pay}=setup();
  pay(day+'T09:00:00','HKD 35');
  const add=(time,raw)=>{
    const e=ctx.createEvent({source:'Mox',raw},new Date(day+'T'+time));
    ctx.saveEvent(e);return e;
  };
  const raw='You got HKD5 refund from Test Cafe.';
  add('10:00:00',raw);
  assert.equal(ctx.creditPlan(ctx.cleanupPlan()).matched.length,0);
  pay(day+'T09:30:00','HKD 5');
  assert.equal(ctx.creditPlan(ctx.cleanupPlan()).matched.length,1);
  add('10:00:02',raw);
  assert.equal(ctx.creditPlan(ctx.cleanupPlan()).matched.length,0);
  for(const text of ['Refund pending',raw+' You spent HKD 5 at Store','You got USD7 refund from Demo...','You got HKD50 refund from Test Cafe. Pending'])
    assert.equal(ctx.moxCredit(add('11:00:01',text)),null);
});

test('Same Mox credit ID with conflicting amounts cannot be applied twice', () => {
  const {ctx,pay}=setup();
  for(const amount of [35,39]){
    pay(day+'T09:00:00','HKD '+amount);
    const raw='You got HKD'+amount+' refund from Test Cafe.';
    ctx.saveEvent(ctx.createEvent({source:'Mox',raw,transactionId:'one-credit'},new Date(day+'T10:00:00')));
  }
  assert.equal(ctx.creditPlan(ctx.cleanupPlan()).matched.length,0);
  assert.equal(ctx.creditPlan(ctx.cleanupPlan()).unmatched.length,2);
});

test('Cross-month linked refund protects the purchase from a manual edit or exclusion', async () => {
  const {ctx,pay}=setup();
  ctx.message=async()=>{};
  const purchase=pay('2026-12-30T10:00:00','HKD 30');
  const raw='You got HKD30 refund from Test Cafe.';
  const e=ctx.createEvent({source:'Mox',raw},new Date(day+'T10:00:00'));
  ctx.saveEvent(e);
  ctx.applyCredits(ctx.creditPlan(ctx.cleanupPlan()).matched,true);
  assert.equal(await ctx.saveJournalEdit(purchase,{status:'ignored'}),false);
  assert.equal(await ctx.saveJournalEdit(purchase,{amountMinor:5000}),false);
  assert.equal(ctx.weekTotals(day,null).cur,0);
  const refund=ctx.loadMonth(day).events.find(x=>x.id===e.id);
  assert.equal(await ctx.saveJournalEdit(refund,{status:'ignored'}),true);
  assert.equal(await ctx.saveJournalEdit(purchase,{status:'ignored'}),true);
  assert.equal(ctx.weekTotals(day,null).cur,0);
});

test('Alipay credit can add a location only to a recent, unique merchant and exact amount', () => {
  function trial({store='Alipay*Demo',suffix='\\TOWN',date=day,repeat=false,close=false,source='Mox'}={}){
    const {ctx}=setup();
    const add=(when,raw,src='Mox')=>{
      const e=ctx.createEvent({source:src,raw},new Date(when));
      ctx.saveEvent(e);return e;
    };
    const raw='You spent CNY20 at '+store;
    const p=add(date+'T09:00:00',raw,source);
    if(repeat) {
      const extra=add(date+'T09:00:30',raw,source);
      if(close) ctx.saveOverride(extra,{status:'ignored',confirmed:true});
    }
    const credit=add(day+'T11:00:00','You got CNY20 refund from '+store.split('\\')[0]+suffix+'.');
    const list=ctx.creditPlan(ctx.cleanupPlan()).matched;
    if(list.length){
      assert.equal(list[0].purchase.id,p.id);
      ctx.applyCredits(list,true);
      assert.equal(ctx.loadMonth(day).events.find(x=>x.id===credit.id).merchant,store);
    }
    return list.length;
  }
  assert.equal(trial(),1);
  for (const opts of [{store:'Demo'}, {suffix:' Other'}, {suffix:'\\PAY 2'}, {store:'Alipay*Demo\\CITY'},
    {date:'2026-12-22'}, {repeat:true}, {repeat:true,close:true}])
    assert.equal(trial(opts),0,JSON.stringify(opts));
});

test('Mox network maintenance does not hide mixed payment messages',()=>{
  const {ctx}=setup();
  const text='FPS services and Payment Connect will be unavailable for maintenance.';
  assert.equal(ctx.moxService(text),true);
  for(const more of [' You spent CNY12',' Payment successful',' Fee deducted',' Refund processed'])
    assert.equal(ctx.moxService(text+more),false);
});

test('Mox card verification requests stay in the journal without counting as purchases', () => {
  const {ctx}=setup();
  for (const amount of ['CNY23.50','JPY0']) {
    const raw='💳 Tap here to verify the payment of '+amount+' for your purchase at Example on 2027-01-03 10:00:00HKT with Mox card ending 0000. Any doubt call 000000 or contact us via Mox App.';
    const e=ctx.createEvent({source:'Mox',raw},new Date(day+'T10:00:00'));
    assert.equal(e.status,'ignored');
    ctx.saveEvent({...e,status:'review'});
    for(const extra of [' Payment approved',' Refund processed',' You spent CNY23.50 at Example',' Fee charged'])
      assert.equal(ctx.bankMovement('Mox',raw+extra),null);
  }
  assert.equal(ctx.loadMonth(day).events.length,2);
  assert.equal(ctx.reviewQueue(day).length,0);
  assert.equal(ctx.cleanupPlan().junk.length,0);
  ctx.saveEvent(ctx.createEvent({source:'Mox',raw:'You spent CNY23.50 at Example'},new Date(day+'T10:00:08')));
  assert.equal(ctx.auditHistory().counts.expenses,1);
});

test('A new payee and the Money Safe introduction only qualify without a real transaction', () => {
  const {ctx}=setup();
  for (const raw of ['✅ Your new HKD payee DEMO has been successfully created.',
    'You can now use Money Safe for protection for your deposits. Funds will be restricted from all outward transactions.']) {
    assert.equal(ctx.moxService(raw),true);
    for (const more of [' You spent CNY 23',' Transfer sent',' Money Safe withdrawal',' Refund issued',' Fee charged'])
      assert.equal(ctx.moxService(raw+more),false);
    const e=ctx.createEvent({source:'Mox',raw},new Date(day+'T10:00:00'));
    assert.equal(ctx.isJunk(e),true);
  }
});
