// Run with node tests/verify-input.cjs. Only synthetic notifications, in memory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const script of ['SpendWidget.js', 'SpendWidget-CN.js']) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'SpendWidget', script), 'utf8');
  const files = new Map();
  const dirs = new Set(['/docs']);
  const fm = {
    documentsDirectory: () => '/docs',
    joinPath: path.posix.join,
    fileExists: p => files.has(p) || dirs.has(p),
    isDirectory: p => dirs.has(p),
    createDirectory: p => dirs.add(p),
    writeString: (p, s) => files.set(p, s),
    readString: p => files.get(p),
    remove: p => files.delete(p),
    move(a, b) {
      assert(files.has(a) && !files.has(b));
      files.set(b, files.get(a));
      files.delete(a);
    },
    listContents: p => [...dirs, ...files.keys()]
      .filter(f => path.posix.dirname(f) === p).map(f => path.posix.basename(f))
  };
  let id = 0;
  const ctx = vm.createContext({
    Color: class {}, FileManager: { local: () => fm }, UUID: { string: () => 'id-' + ++id }
  });
  vm.runInContext(source.split('// ===== MAIN =====')[0], ctx);
  ctx.saveSettings({ alipay: 'parse', wechat: 'parse' });
  const parse = obj => ctx.parseNotification(ctx.unpackInput(obj));
  const octopus = amount => ({ card: 'Octopus', merchant: 'MTR', amount });
  const event = obj => ctx.createEvent(ctx.unpackInput(obj), new Date());

  for (const field of ['transactionId', 'transactionID', 'transaction_id', 'TransactionId', 'TransactionID']) {
    const e = event({ source: 'Apple Wallet', ...octopus(7), [field]: ' tx-A3 ' });
    assert.equal(e.source, 'Octopus');
    assert.equal(e.transactionId, 'tx-A3');
    assert.equal(event({ source: 'Mox', message: 'You spent HKD 10 at Cafe', [field]: 123 }).transactionId, '123');
  }
  assert.equal(event({ ...octopus(7), id: 'x', notificationId: 'y', originalTransactionId: 'z' }).transactionId, undefined);
  for (const bad of [null, 0, '', 'none', 'unknown', {}, -2, Number.MAX_SAFE_INTEGER + 1, 'x'.repeat(257)]) {
    assert.equal(event({ ...octopus(7), transactionId: bad }).transactionId, undefined);
  }
  assert.equal(event({ card: 'Mox', amount: 5 }).source, 'Wallet');
  assert.equal(event({ source: 'Wallet', card: '八达通', amount: 5 }).source, 'Octopus');

  for (const [amount, currency, expected, minor] of [
    ['HK$12,40', '', 'HKD', 1240], ['1.234,56 HKD', '', 'HKD', 123456],
    ['HK$1,234.56', '', 'HKD', 123456], ['1\u202f234,56', 'EUR', 'EUR', 123456],
    ['JPY 1000', '', 'JPY', 1000], ['¥100', 'JPY', 'JPY', 100],
    ['¥25.10', '', 'CNY', 2510], ['€10', '', 'EUR', 1000],
    ['US$ 5', '', 'USD', 500], ['$5', 'USD', 'USD', 500],
    [12.4, '', 'HKD', 1240]
  ]) {
    const p = parse({ ...octopus(amount), currency });
    assert.equal(p.status, 'expense', String(amount));
    assert.equal(p.currency, expected, String(amount));
    assert.equal(p.amountMinor, minor, String(amount));
  }
  for (const amount of ['-HK$12.40', '−12.40', 'HK$-12', '(HK$12)', '12.345',
    '12.34.56', '1,23,4', '12 40', 'JPY 1.5', 'XYZ 30', 'abc']) {
    assert.match(ctx.ingest(octopus(amount)), /^На проверку/, amount);
  }
  for (const currency of ['EUR', 'XYZ']) {
    assert.equal(parse({ ...octopus('HK$12'), currency }).status, 'review');
  }
  const before = files.size;
  for (const amount of ['', 0, 'HK$0,00', 'HK$0.00']) {
    assert.match(ctx.ingest(octopus(amount)), /^Вход\/нулевая сумма/);
  }
  assert.equal(files.size, before);
  assert.match(ctx.ingest(octopus('HK$12,40')), /^Записано: 12\.40 HKD/);

  for (const [source, message] of [
    ['PayMe', 'Payment of HK$80.00 to Shop failed.'],
    ['Octopus', 'Payment of HK$20.00 failed'], ['Octopus', 'You earned a HK$5 reward'],
    ['Octopus', 'HK$15 for Train. Transaction declined.'],
    ['Alipay', '支付失败 ¥28.00'], ['Mox', 'Payment declined'],
    ['Alipay', 'Balance ¥38.00'], ['Octopus', 'Your new balance is HK$23.00.'],
    ['Alipay', '点击领2元红包'], ['Alipay', '消费满50元享优惠'],
    ['Mox', 'Claim your HK$15 voucher'], ['Mox', 'New notification'],
    ['SC', 'Security alert: Login from a new device.']
  ]) {
    assert.equal(parse({ source, message }).status, 'ignored', message);
  }
  for (const [source, message] of [
    ['WeChat', '付款成功 ¥30.00 交易取消'], ['Alipay', '支付成功，余额为 ¥38.00'],
    ['Alipay', '付款成功 ¥12,40'], ['Octopus', 'Paid CNY 25 at MTR'],
    ['Mox', 'Refund of HK$12 for a failed transaction'],
    ['Mox', 'You spent HKD 12 at Cafe. Your other payment failed.'],
    ['Mox', 'Payment of HK$12 cancelled'], ['Alipay', '支付失败，退款 ¥25'],
    ['PayMe', 'Payment reversed HK$20'], ['SC', 'Your account was debited HKD 22'],
    ['Unknown', 'Payment received HK$20']
  ]) {
    assert.equal(parse({ source, message }).status, 'review', message);
  }
  assert.equal(parse({ ...octopus(5), message: 'Payment declined' }).status, 'ignored');
  assert.equal(parse({ ...octopus(5), message: 'Refund' }).status, 'review');
  ctx.saveSettings({ wechat: 'review', alipay: 'ignore' });
  assert.equal(parse({ source: 'WeChat', message: '微信支付 ¥18.00' }).status, 'review');
  assert.equal(parse({ source: 'WeChat', message: '退款提醒' }).status, 'review');
  assert.equal(parse({ source: 'Alipay', message: '支付成功 ¥18.00' }).status, 'ignored');
  const initialSize = files.size;
  for (const wrapper of [{}, { source: 'Mox' }, { app: 'SC', notification: {} },
    { source: 'Mox', message: '[object Object]' }, { source: 'WeChat', message: 'Hello there' },
    { source: 'WeChat', message: '点击领2元红包' }]) {
    assert.doesNotMatch(ctx.ingest(wrapper), /^(На проверку|Записано)/);
  }
  assert.equal(files.size, initialSize);
  ctx.saveSettings({ wechat: 'parse', alipay: 'parse' });
  for (const [source, message, minor] of [
    ['Octopus', 'Octopus · HK$4.70 · MTR', 470],
    ['Alipay', '你有一笔252.30元的支出，点击领2元电费红包。', 25230],
    ['WeChat', '微信支付 ¥36.00 商户：瑞幸咖啡', 3600],
    ['Alipay', '支付成功 ¥50.00 收款方：Example，余额¥89.00', 5000]
  ]) {
    assert.equal(parse({ source, message }).amountMinor, minor, message);
  }

  for (const message of ['Your one-time password is 938214', 'Login OTP 938214',
    '登录验证码 938214', '938214 ' + 'x'.repeat(8200) + ' verification code']) {
    ctx.ingest({ source: 'Mox', message });
  }
  assert(![...files.values()].some(json => json.includes('938214')));
  console.log('PASS ' + script + ' wallet amounts, payment status, promotions and OTP');
}
