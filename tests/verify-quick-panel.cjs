// Run the actual script once per widget render, control tap or Shortcut call.
// Only the simulated local files survive between runs. No device or network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../QuickActions/QuickActions.js'), 'utf8');
const script = new vm.Script('(async()=>{\n' + source + '\n})()');
const pref = '/local/qa-desktop-menu.txt', session = '/local/qa-panel-v1.json';
const files = new Map();
let now = Date.UTC(2026,11,13), serial = 0;
const uuid = () => '01234567-89AB-4CDE-8888-' + String(++serial).padStart(12,'0');
const fm = {
  documentsDirectory:()=>'/local', joinPath:(a,b)=>a+'/'+b,
  fileExists:p=>files.has(p), readString:p=>files.get(p),
  writeString:(p,s)=>files.set(p,s), remove:p=>files.delete(p),
  move(a,b) { assert(files.has(a)); files.set(b,files.get(a)); files.delete(a); }
};
class Node {
  children = [];
  add(child) { this.children.push(child); return child; }
  addStack() { return this.add(new this.constructor()); }
  addText(text) { return this.add({text}); }
  addImage(image) { return this.add({image,applyFittingContentMode(){}}); }
  setAction(title,{id}) { this.action={title,id}; }
  setPadding(){} addSpacer(){} centerAlignContent(){} layoutVertically(){} layoutHorizontally(){}
  async presentMedium(){}
}
const flat = node => [node, ...(node.children||[]).flatMap(flat)];
async function run({id, token, legacy, ios=27, name='QuickActions', io={}, family='medium'}={}) {
  class Widget extends Node {}
  if (legacy) Widget.prototype.setAction = undefined;
  let widget, output, done=0;
  const runsInWidget = token===undefined && !!family;
  await script.runInNewContext({
    Date:class extends Date { static now(){return now;} }, UUID:{string:uuid},
    FileManager:{local:()=>({...fm,...io})}, Device:{systemVersion:()=>String(ios),screenSize:()=>({width:430,height:932})},
    args:{widgetAction:id?{id}:null,shortcutParameter:token===undefined?null:'qa-panel:'+token},
    config:{runsInWidget,runsInApp:!family,widgetFamily:runsInWidget?family:null},
    ListWidget:Widget, Color:class{}, Rect:class{}, Size:class{constructor(width,height){Object.assign(this,{width,height});}},
    Font:{semiboldSystemFont(){},systemFont(){}}, SFSymbol:{named:symbol=>({image:{symbol},applyFont(){}})},
    DrawContext:class{setFont(){} setTextColor(){} setTextAlignedCenter(){} drawTextInRect(text){this.text=text;} getImage(){return {text:this.text};}},
    Script:{name:()=>name,setWidget:w=>widget=w,setShortcutOutput:s=>output=s,complete:()=>done++}
  });
  assert.equal(done,1);
  if (token!==undefined) { assert.equal(widget,undefined); return output; }
  assert.equal(output,undefined);
  return flat(widget);
}

const direct = name=>'shortcuts://run-shortcut?name=QA%20'+name;
const pages = ['vpn','alarm',null,'timer',null,null];
function checkTiles(nodes, interactive) {
  const tiles=nodes.filter(n=>n.size?.height===61 && n.size.width===104);
  assert.equal(tiles.length,6);
  const links=[direct('VPN'),direct('Alarm'),'googletranslate://',direct('Timer'),direct('Home'),/^https:\/\/joom-team\.slack\.com\//];
  for (const [i,tile] of tiles.entries()) {
    const nested=flat(tile), images=nested.filter(n=>n.image);
    assert.equal(images.length,2);
    assert.equal(images[0].image.symbol,['globe','alarm','character.bubble','timer','house','bubble.left'][i]);
    const badge = pages[i] && interactive && files.get(pref)==='demo-v1' ? ' · тест' : '';
    assert.equal(images[1].image.text,['VPN','Будильник','Перевод','Таймер','Домой','Slack себе'][i]+badge);
    if (interactive && pages[i]) {
      assert.deepEqual(tile.action,{title:images[1].image.text,id:'qa:'+pages[i]});
      assert(!nested.some(n=>n.url));
    } else {
      assert(!nested.some(n=>n.action));
      for(const n of [tile,...images]) i===5 ? assert.match(n.url,links[i]) : assert.equal(n.url,links[i]);
    }
  }
}
function choices(nodes) {
  const back=nodes.find(n=>n.action?.id==='qa:back');
  assert(back && !flat(back).some(n=>n.url));
  const mapping = {};
  for (const cell of nodes.filter(n=>n.children && n.url)) {
    const label = cell.children.find(n=>n.text);
    assert.equal(label.url,cell.url);
    const token=new URL(cell.url).searchParams.get('text');
    assert.match(token,/^[a-f0-9-]{36}$/i);
    assert.equal(cell.url,direct('Panel')+'&input=text&text='+token);
    mapping[label.text]=token;
  }
  assert.equal(new Set(Object.values(mapping)).size,Object.keys(mapping).length);
  return mapping;
}
const values={
  alarm:['08:00','08:40','09:30','18:00','19:00','20:00','21:00','22:00','23:00'],
  timer:['5','10','15','20','25','30','45','60','90'],
  vpn:['Sota Connect','Happ Plus']
};
const openPage = async page => choices(await run({id:'qa:'+page}));
const fail = ()=>{throw Error('Simulated I/O failure');};
(async()=>{
  for (const val of [undefined,'1','0','bad','']) {
    if (val!==undefined) files.set(pref,val);
    checkTiles(await run(),false);
  }
  files.set(pref,'panel-v1');
  for(const opts of [{legacy:true},{ios:16},{family:null},{family:'large'},{name:'Alias'}])
    checkTiles(await run(opts),false);
  for(const mode of ['panel-v1','demo-v1']) {
    files.set(pref,mode);
    checkTiles(await run(),true);
    for (const [page,items] of Object.entries(values)) {
      const labels=items.map(v=>page==='timer'?v+' мин':v).concat(page==='vpn'?'Все':'Другое');
      for(const [i,label] of labels.entries()) {
        const links=await openPage(page);
        assert.deepEqual(Object.keys(links).sort(),labels.slice().sort());
        const refreshed=await run();
        assert.deepEqual(choices(refreshed),links);
        assert.equal(refreshed.some(n=>n.text?.startsWith('Тест')),mode==='demo-v1');
        assert.equal(+refreshed[0].refreshAfterDate,now+120000);
        const token=links[label];
        assert.equal(await run({token}),(mode==='demo-v1'?'demo/':'')+page+'/'+(items[i]||'other'));
        assert.equal(await run({token}),'expired');
        assert.equal(await run({token:links[labels[(i+1)%labels.length]]}),'expired');
        checkTiles(await run(),true);
        assert.deepEqual([...files.keys()],[pref]);
      }
    }
    const token=(await openPage('vpn'))['Sota Connect'];
    checkTiles(await run({id:'qa:back'}),true);
    assert.equal(await run({token}),'expired');
  }
  for (const opts of [{legacy:true},{family:null},{name:'Alias'},{io:{readString:fail}},{id:'qa:vpn',io:{writeString:fail}}]) {
    const nodes=await run(opts);
    assert(!nodes.some(n=>/name=QA%20(VPN|Timer|Alarm)/.test(n.url)), 'demo must not launch live actions');
    assert(nodes.some(n=>n.url?.includes('action=panel-help')));
  }

  files.set(pref,'panel-v1');
  const old=(await openPage('timer'))['10 мин'];
  const token=(await openPage('alarm'))['08:40'];
  assert.equal(await run({token:''}),'ready');
  for (const invalid of [old,uuid(),'vpn/Sota Connect',token+'&extra=1'])
    assert.equal(await run({token:invalid}),'expired');
  files.set(pref,'demo-v1');
  assert.equal(await run({token}),'expired');
  files.set(pref,'panel-v1');
  for(const io of [{readString:fail},{move:fail}]) assert.equal(await run({token,io}),'expired');
  now+=120000;
  assert.equal(await run({token}),'expired');
  checkTiles(await run(),true);
  const changed=(await openPage('vpn'))['Happ Plus'];
  const race={move(a,b){fm.move(a,b); files.set(b,'{}');}};
  assert.equal(await run({token:changed,io:race}),'expired');
  const disabled=(await openPage('vpn'))['Sota Connect'];
  assert.equal(await run({token:disabled,io:{move(a,b){fm.move(a,b);files.set(pref,'0');}}}),'expired');
  files.set(pref,'panel-v1');
  const last=(await openPage('alarm'))['08:40'];
  now+=119999;
  assert.equal(await run({token:last}),'alarm/08:40');
  const valid=(await openPage('timer'))['20 мин'];
  const data=JSON.parse(files.get(session));
  for(const invalid of ['{',null,{...data,page:'__proto__'},{...data,ids:data.ids.map(()=>valid)},{...data,at:now+1}]) {
    files.set(session,typeof invalid==='string'?invalid:JSON.stringify(invalid));
    assert.equal(await run({token:valid}),'expired');
  }
  console.log('QuickActions panel: all 23 choices in live/demo, refresh, cancellation, expiry, replay, fallback and I/O checks passed.');
})().catch(e=>{console.error(e);process.exitCode=1;});
