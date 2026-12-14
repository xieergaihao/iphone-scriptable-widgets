// Run with node tests/verify-updater.cjs. No network or device data.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const updater = read('Updater/Updater.js');
const regular = read('SpendWidget/SpendWidget.js');
const cn = read('SpendWidget/SpendWidget-CN.js');
const header = '// Variables used by Scriptable.\n// These must be at the very top of the file. Do not edit.\n// icon-color: blue; icon-glyph: magic;\n';
const oldCN = header + cn + '\n// previous';
const oldRegular = regular + '\n// previous';
const sha = '1'.repeat(40);

async function update(initial = {}, failure, choice, setting, interactive=true) {
  const files = { 'Updater.js': updater, ...initial };
  const writes = [];
  const state = { 'updater-state.json': '{"sha":"previous"}' };
  const pref = 'qa-desktop-menu.txt';
  const session = 'qa-panel-v1.json';
  state[session] = 'pending';
  if (setting !== undefined) state[pref] = setting;
  const answers = Array.isArray(choice) ? [...choice] : [choice];
  const cloud = {
    listContents: () => Object.keys(files),
    joinPath: (_, name) => name,
    fileExists: name => Object.hasOwn(files, name),
    isFileStoredIniCloud: () => true,
    isFileDownloaded: name => files[name] !== null,
    readString(name) {
      if (name === failure) throw new Error('read failed');
      return files[name];
    },
    writeString(name, code) { writes.push(name); files[name] = code; }
  };
  const local = {
    documentsDirectory: () => '/local',
    fileExists: name => Object.hasOwn(state, name),
    readString(name) {
      if (name === failure) throw new Error('unavailable');
      return state[name];
    },
    remove(name) { assert.equal(name, session); delete state[name]; },
    joinPath: (_, name) => name,
    writeString(name, value) { state[name] = value; }
  };
  class Request {
    constructor(url) { this.url = new URL(url); this.response = { statusCode: 200 }; }
    async loadString() {
      if (this.url.hostname === 'api.github.com') return sha;
      const file = decodeURI(this.url.pathname.split('/' + sha + '/')[1]);
      if (file === failure) throw new Error('download failed');
      return read(file);
    }
  }
  let report, url;
  const sheets = [];
  await vm.runInNewContext('(async()=>{\n' + updater + '\n})()', {
    FileManager: { iCloud: () => cloud, local: () => local },
    module: { filename: 'Updater.js' }, Request, config: { runsInApp: choice !== undefined },
    Device: { systemVersion: () => '27.2' }, UUID: { string: () => 'unused' },
    ListWidget: class { addStack(){ return interactive ? {setAction(){}} : {}; } },
    Alert: class {
      constructor() { this.actions = []; }
      addAction(name) { this.actions.push(name); }
      addCancelAction() {}
      async presentSheet() { sheets.push(this); return answers.shift(); }
    },
    Safari: { open(value) { assert.equal(url, undefined); url = value; } },
    Script: { setShortcutOutput(value) { report = value; }, complete() {} }
  });
  return { files, writes, report, url, sheets, setting: state[pref], session:state[session], installed: JSON.parse(state['updater-state.json']).sha };
}

(async () => {
  for (const [i,name] of ['QA Alarm','QA VPN','Перевод экрана','Ответ голосом'].entries()) {
    const result = await update({},undefined,i);
    assert.equal(decodeURIComponent(result.url), 'https://raw.githubusercontent.com/xieergaihao/iphone-scriptable-widgets/'+sha+'/Shortcuts/'+name+'.shortcut');
  }
  assert.equal((await update({},undefined,-1)).url, undefined);
  for (const [before, interactive, name] of [
    ['panel-v1', true, 'QA Panel'], ['demo-v1', true, 'QA Panel'],
    ['0', true, 'QA Alarm'], ['1', true, 'QA Alarm'], [undefined, true, 'QA Alarm'],
    ['panel-v1', false, 'QA Alarm']
  ]) {
    const result = await update({}, undefined, 0, before, interactive);
    assert.equal(result.sheets.length, 1);
    const [menu] = result.sheets;
    assert.equal(menu.actions[0], 'Обновить будильник');
    assert.ok(menu.message.includes('«'+name+'»') && menu.message.includes('«Заменить»'));
    assert.equal(result.url, 'https://raw.githubusercontent.com/xieergaihao/iphone-scriptable-widgets/'+sha+'/Shortcuts/'+encodeURIComponent(name)+'.shortcut');
    assert.equal(result.setting, before);
    assert.equal(result.session, 'pending');
  }
  const fallback = await update({}, undefined, [4,4], 'panel-v1');
  assert.equal(fallback.sheets[1].actions[4], 'Скачать QA Alarm');
  assert.ok(fallback.url.endsWith('/Shortcuts/QA%20Alarm.shortcut'));
  assert.equal(fallback.setting, 'panel-v1');
  assert.equal(fallback.session, 'pending');
  const unreadable = await update({}, 'qa-desktop-menu.txt', -1, 'panel-v1');
  assert.deepEqual(unreadable.sheets[0].actions.slice(0,2), ['Скачать QA Panel', 'Скачать QA Alarm']);
  assert.equal(unreadable.url, undefined);
  assert.equal(unreadable.session, 'pending');
  assert.equal(unreadable.setting, 'panel-v1');
  const download = await update({}, undefined, [4, 0]);
  assert.equal(decodeURIComponent(download.url), 'https://raw.githubusercontent.com/xieergaihao/iphone-scriptable-widgets/'+sha+'/Shortcuts/QA Panel.shortcut');
  assert.equal(download.setting, undefined);
  assert.equal(download.session,'pending');
  for (const [choice, before, after] of [[1,undefined,'demo-v1'],[2,'demo-v1','panel-v1'],[3,'panel-v1','0'],
    [3,'1','0'],[1,'demo-v1','demo-v1'],[-1,'1','1'],[-1,undefined,undefined]]) {
    const result = await update({}, undefined, [4, choice], before);
    assert.equal(result.setting, after);
    assert.equal(result.session,before===after?'pending':undefined);
    assert.equal(result.url, undefined);
    assert.equal(result.installed, sha);
    assert(!Object.hasOwn(result.files, 'qa-desktop-menu.txt'));
  }
  for(const [initial,interactive] of [[{},false],[{'W.js':read('QuickActions/QuickActions.js')},true]]) {
    const off=await update(initial,undefined,[4,0],'panel-v1',interactive);
    assert.equal(off.setting,'0');
    assert.equal(off.session,undefined);
    assert.equal(off.url,undefined);
  }
  const first = await update();
  assert.equal(first.files['SpendWidget.js'], regular);
  assert(!('SpendWidget-CN.js' in first.files));
  assert.equal(first.installed, sha, first.report);

  for (const name of ['SpendWidget.js', 'SpendWidget-CN.js', 'Расходы.js']) {
    const result = await update({ [name]: oldCN });
    assert.equal(result.files[name], header + cn);
    assert.equal(result.files[name + '.bak'], oldCN);
    if (name !== 'SpendWidget.js') assert(!('SpendWidget.js' in result.files));
    assert.equal(result.installed, sha, result.report);
  }

  const aliases = await update({ 'Быстрые.js': header + read('QuickActions/QuickActions.js'),
    'Тело.js': header + read('Body/Тело.js'), 'Updater.js': header + updater });
  assert(!aliases.files['QuickActions.js']);
  assert(!aliases.files['Быстрые.js.bak']);
  assert.match(aliases.report, /^= Быстрые$/m);
  assert.equal(aliases.installed,sha,aliases.report);

  const both = await update({ 'HK.js': oldRegular, 'CN.js': oldCN });
  assert.equal(both.files['HK.js'], regular);
  assert.equal(both.files['CN.js'], header + cn);
  assert(!('SpendWidget.js' in both.files));
  assert.equal(both.installed, sha, both.report);

  // Настройки, стиль перевода строк и пустые строки в конце не меняют код.
  const sample = { ...first.files, 'Calendar.js': first.files['MyDay.js'], 'CN.js': cn };
  const phone = {};
  for (const [name, code] of Object.entries(sample)) {
    phone[name] = (header + '\n' + code + '\n\n').replace(/\n/g, '\r\n');
    phone[name + '.bak'] = 'old backup of ' + name;
  }
  phone['Updater.js'] = header + updater.trimEnd();
  const unchanged = await update(phone);
  assert.deepEqual(unchanged.writes, []);
  assert.deepEqual(unchanged.files, phone);
  assert.equal(unchanged.report.split('\n').length, Object.keys(sample).length);
  assert(unchanged.report.split('\n').every(line => line.startsWith('= ')));
  assert.equal(unchanged.installed, sha);

  // Обновление переименованного MyDay с собственным значком.
  const custom = header.replace('blue', 'deep-green').replace('magic', 'calendar');
  const previous = custom + sample['Calendar.js'].replace(/^\/\/ MyDay v\d+/, '// MyDay v4') + '\n// old';
  const upgraded = await update({ ...phone, 'Calendar.js': previous });
  assert.deepEqual(upgraded.writes, ['Calendar.js.bak', 'Calendar.js']);
  assert.equal(upgraded.files['Calendar.js.bak'], previous);
  assert.equal(upgraded.files['Calendar.js'], custom + sample['Calendar.js']);
  const again = await update(upgraded.files);
  assert.deepEqual(again.writes, []);
  assert.equal(again.files['Calendar.js.bak'], previous);

  const unrelated = header + '// MyDay v2 personal calendar\nconst WORK_CALENDAR_NAME = "";';
  const safe = await update({ ...phone, 'Calendar.js': unrelated });
  assert.deepEqual(safe.writes, []);
  assert.equal(safe.files['Calendar.js'], unrelated);

  for (const [initial, failure] of [
    [{ 'SpendWidget.js': null }],
    [{ 'SpendWidget-CN.js': null }],
    [{ 'SpendWidget.js': oldCN }, 'SpendWidget.js'],
    [{ 'SpendWidget.js': '// unrelated' }],
    [{ 'SpendWidget.js': oldCN }, 'SpendWidget/SpendWidget-CN.js'],
    [{}, 'MyDayWidget/MyDayWidget.js']
  ]) {
    const { files, installed, report } = await update(initial, failure);
    assert.match(report, /✗/);
    assert.equal(installed, 'previous');
    assert(files['QuickActions.js']);
    for (const name of Object.keys(initial)) assert.equal(files[name], initial[name]);
    if ('SpendWidget-CN.js' in initial) assert(!('SpendWidget.js' in files));
  }
  console.log('Updater checks passed: fresh install, CN, aliases, metadata, repeated runs, backups, unreadable files and partial updates.');
})().catch(e => { console.error(e); process.exitCode = 1; });
