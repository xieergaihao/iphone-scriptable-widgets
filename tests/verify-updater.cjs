// Run with node tests/verify-updater.cjs. No network or device data.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const updater = read('Updater/Updater.js');
const regular = read('SpendWidget/SpendWidget.js');
const cn = read('SpendWidget/SpendWidget-CN.js');
const oldCN = '// Variables used by Scriptable.\n' + cn + '\n// previous';
const oldRegular = regular + '\n// previous';
const sha = '1'.repeat(40);

async function update(initial = {}, failure) {
  const files = { 'Updater.js': updater, ...initial };
  const state = { 'updater-state.json': '{"sha":"previous"}' };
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
    writeString(name, code) { files[name] = code; }
  };
  const local = {
    documentsDirectory: () => '/local',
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
  let report;
  await vm.runInNewContext('(async()=>{\n' + updater + '\n})()', {
    FileManager: { iCloud: () => cloud, local: () => local },
    module: { filename: 'Updater.js' }, Request, config: {},
    Script: { setShortcutOutput(value) { report = value; }, complete() {} }
  });
  return { files, report, installed: JSON.parse(state['updater-state.json']).sha };
}

(async () => {
  const first = await update();
  assert.equal(first.files['SpendWidget.js'], regular);
  assert(!('SpendWidget-CN.js' in first.files));
  assert.equal(first.installed, sha, first.report);

  for (const name of ['SpendWidget.js', 'SpendWidget-CN.js', 'Расходы.js']) {
    const result = await update({ [name]: oldCN });
    assert.equal(result.files[name], cn);
    assert.equal(result.files[name + '.bak'], oldCN);
    if (name !== 'SpendWidget.js') assert(!('SpendWidget.js' in result.files));
    assert.equal(result.installed, sha, result.report);
  }

  const header = '// Variables used by Scriptable.\n// These must be at the very top of the file. Do not edit.\n// icon-color: blue; icon-glyph: magic;\n';
  const aliases = await update({ 'Быстрые.js': header + read('QuickActions/QuickActions.js'),
    'Тело.js': header + read('Body/Тело.js'), 'Updater.js': header + updater });
  assert(!aliases.files['QuickActions.js']);
  assert(aliases.files['Быстрые.js.bak'].startsWith(header));
  assert.equal(aliases.installed,sha,aliases.report);

  const both = await update({ 'HK.js': oldRegular, 'CN.js': oldCN });
  assert.equal(both.files['HK.js'], regular);
  assert.equal(both.files['CN.js'], cn);
  assert(!('SpendWidget.js' in both.files));
  assert.equal(both.installed, sha, both.report);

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
  console.log('Updater checks passed: fresh install, CN, aliases, backups, unreadable files and partial updates.');
})().catch(e => { console.error(e); process.exitCode = 1; });
