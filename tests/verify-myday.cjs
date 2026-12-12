const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../MyDayWidget/MyDayWidget.js'),'utf8');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
new AsyncFunction(source);
const fixed=new Date(2026,9,12,12).getTime();
class Clock extends Date {constructor(...args){super(...(args.length?args:[fixed]))}static now(){return fixed}}
function at(day,hour){return new Date(2026,9,day,hour)}
function event(id,day,start,end,title='Example meeting'){return {identifier:id,title,startDate:at(day,start),endDate:at(day,end),isAllDay:false,calendar:{color:'blue'}}}
async function run(events,{parameter='Work',calendars=[{title:'Work'}],cache=null,files={},onlineSha=null,timeout=0,downloaded=true,clock=Clock}={}){
 const labels=[];let completed=false;let shown=false;
 class Stack{addStack(){return new Stack()}addText(t){labels.push(String(t));return {}}addImage(){return {}}addSpacer(){}centerAlignContent(){}bottomAlignContent(){}layoutVertically(){}setPadding(){}async presentMedium(){shown=true}}
 const storage={...files},requests=[],reads=[];
 if(cache)storage['/docs/myday-weather-cache.json']=cache;
 const manager=dir=>({
  joinPath:(a,b)=>a+'/'+b,documentsDirectory:()=>dir,
  fileExists:path=>Object.hasOwn(storage,path),isFileDownloaded:()=>downloaded,
  readString(path){reads.push(path);return JSON.stringify(storage[path])},
  writeString(path,value){storage[path]=JSON.parse(value)}
 });
 class Request{
  constructor(url){this.url=url;requests.push(url)}
  async loadString(){if(!onlineSha)throw Error('offline');return onlineSha}
  async loadJSON(){
   if(timeout===14000)return new Promise(()=>{});
   if(timeout===5000){
    if(this.url.includes('aqhi'))return new Promise(()=>{});
    if(this.url.includes('warnsum'))return {};
    return {current:{temperature_2m:21,weather_code:1,relative_humidity_2m:50,wind_speed_10m:2},
     daily:{temperature_2m_max:[25],temperature_2m_min:[20],precipitation_probability_max:[0]}};
   }
   throw Error('offline');
  }
 }
 const context={args:{widgetParameter:parameter},Date:clock,Request,Color:class{},FileManager:{local:()=>manager('/docs'),iCloud:()=>manager('/cloud')},ListWidget:Stack,Font:{semiboldSystemFont:()=>({}),systemFont:()=>({})},Size:class{},SFSymbol:{named:()=>({image:{}})},Location:{setAccuracyToThreeKilometers(){},async current(){throw new Error('Location disabled in test')}},Calendar:{async forEvents(){return calendars}},CalendarEvent:{async between(a,b,selected){assert.equal(selected.length,1);return events.filter(e=>e.startDate>=a&&e.startDate<b)}},Script:{setWidget(){},complete(){completed=true}},Timer:{schedule(ms,rep,fn){if(ms===timeout){queueMicrotask(fn);return}const t=setTimeout(fn,ms);if(t.unref)t.unref();return t}},config:{runsInApp:true}};
 const result=await vm.runInNewContext('(async()=>{'+source+'\nreturn {agenda,agendaError,weather,slept,hasUpdate};})()',context);
 assert(completed&&shown);return {...result,labels,storage,requests,reads};
}
let checks=0;
async function check(name,fn){await fn();checks++;console.log('PASS '+name)}
(async()=>{
 await check('Today: ongoing meeting, sorting and duplicates',async()=>{const a=event('active',12,11,13);const r=await run([event('later',12,15,16),a,a,event('finished',12,8,9)]);assert(r.agenda.isToday);assert.equal(r.agenda.count,3);assert.equal(r.agenda.events.length,2);assert.equal(r.agenda.events[0].identifier,'active');assert(r.labels.includes('СЕЙЧАС'))});
 await check('Free window and tomorrow first meeting',async()=>{const r=await run([event('next',12,14,15),event('tmr',13,10,11,'Standup')]);assert(r.labels.includes('свободно 2 ч'),r.labels.join('|'));assert(r.labels.includes('Завтра первая: 10:00 · Standup'))});
 await check('Window after ongoing meeting',async()=>{const r=await run([event('now',12,11,13),{...event('next',12,13,15),startDate:new Date(2026,9,12,13,45)}]);assert(r.labels.some(l=>l.startsWith('после: окно 45 мин')),r.labels.join('|'))});
 await check('Overlapping meetings leave no free window',async()=>{const r=await run([{...event('short',12,10,13),endDate:new Date(2026,9,12,12,15)},event('long',12,11,14),event('next',12,13,14)]);assert(!r.labels.some(l=>l.includes('окно')))});
 await check('Completed day selects nearest future agenda',async()=>{const r=await run([event('finished',12,8,9),event('future',14,10,11),event('later',15,10,11)]);assert(!r.agenda.isToday);assert.equal(r.agenda.date.getDate(),14);assert.equal(r.agenda.events[0].identifier,'future')});
 await check('No meetings in next seven days',async()=>{const r=await run([event('too-far',20,10,11)]);assert.equal(r.agenda.events.length,0);assert(r.labels.includes('В ближайшие 7 дней встреч нет'))});
 await check('All-day, holidays, out-of-office and cancellations filtered',async()=>{const titles=['Non-working day','Out of Office','Отпуск','Canceled: Example'];const list=titles.map((t,i)=>event('excluded-'+i,12,15,16,t));list.push({...event('all-day',12,15,16),isAllDay:true});assert.equal((await run(list)).agenda.events.length,0)});
 await check('Missing calendar parameter shown clearly',async()=>{const r=await run([],{parameter:''});assert(r.agendaError.includes('Parameter'));assert(r.labels.includes('Укажи имя календаря в Parameter'))});
 await check('Unknown calendar name handled',async()=>{const r=await run([],{parameter:'Missing'});assert.equal(r.agendaError,'Выбранный календарь не найден')});
 await check('Sunset and AQHI shown, high AQHI warns',async()=>{const r=await run([],{cache:{ts:fixed,data:{temp:25,code:0,high:28,low:22,rain:10,wind:5,hum:70,sunset:'17:47',aqhi:8,uv:9,unit:'ms',tmr:{high:27,low:21,rain:60,wind:12}}}});assert(r.labels.includes('17:47'));assert(r.labels.includes('AQHI 8'));assert(r.labels.includes('УФ 9'));assert(r.labels.some(l=>l.includes('не бегай')))});
 await check('Tomorrow forecast line, humidity instead of wind',async()=>{const r=await run([],{cache:{ts:fixed,data:{temp:25,code:0,high:28,low:22,rain:10,wind:5,hum:70,unit:'ms',tmr:{high:27,low:21,rain:60,wind:12}}}});assert(r.labels.includes('70%'),r.labels.join('|'));assert(r.labels.includes('Завтра'));assert(!r.labels.some(l=>l.includes('м/с')))});
 await check('Legacy weather cache still works offline',async()=>{const r=await run([],{cache:{ts:fixed,data:{temp:25,code:0,high:28,low:22,rain:10}}});assert.equal(r.weather.temp,25);assert(r.labels.includes('25°'));assert(r.labels.includes('Ясно'))});
 const state='/docs/updater-state.json',checkPath='/docs/updater-check.json';
 const a='a'.repeat(40),b='b'.repeat(40);
 const versionFiles=(at,check)=>({[state]:{sha:b,at:new Date(at).toISOString()},[checkPath]:check});
 const weatherData={temp:25,code:0,high:28,low:22,rain:10,warnings:['Тайфун'],aqhi:9,uv:9,unit:'ms',tmr:{high:27,low:21,rain:60}};
 const fresh={ts:fixed,data:weatherData};
 await check('Successful install supersedes previous and simultaneous checks',async()=>{
  for(const ts of [fixed-1000,fixed]){
   const r=await run([],{cache:fresh,files:versionFiles(fixed,{ts,sha:a})});
   assert(!r.hasUpdate&&!r.labels.includes('обновить'));assert.equal(r.requests.length,0);
  }
 });
 await check('A later valid check still suggests the update',async()=>{
  const r=await run([],{cache:fresh,files:versionFiles(fixed-2000,{ts:fixed-1000,sha:a})});
  assert(r.hasUpdate&&r.labels.includes('обновить'));assert.equal(r.requests.length,0);
 });
 await check('Expired, malformed or future checks require fresh evidence',async()=>{
  const old=fixed-7*3600000;
  for(const check of [{ts:old,sha:a},{ts:fixed+1000,sha:a},{ts:'bad',sha:a},{ts:fixed,sha:'wrong'}]){
   const files=versionFiles(old,check);
   const r=await run([],{cache:fresh,files,onlineSha:'error'});
   assert(!r.hasUpdate);assert.equal(r.requests.length,1);
   const ok=await run([],{cache:fresh,files,onlineSha:a});
   assert(ok.hasUpdate);assert.deepEqual(ok.storage[checkPath],{sha:a,ts:fixed});
  }
  assert((await run([],{cache:fresh,files:versionFiles(fixed+1000,{ts:fixed,sha:a})})).hasUpdate);
  assert(!(await run([],{cache:fresh,files:{[state]:{sha:'bad'},[checkPath]:{ts:fixed,sha:a}}})).hasUpdate);
 });
 const day='2026-10-12',days='/docs/BodyWidget-data-v1/days.json';
 const google='/docs/BodyWidget-data-v1/google.json',cloud='/cloud/BodyWidget-google.json';
 const snapshot=(sleepMin,offset)=>({days:{[day]:{sleepMin}},generatedAt:new Date(fixed-offset).toISOString()});
 const apple={[day]:{sleepMin:200}};
 await check('Newest Google sleep takes priority over local Apple sleep',async()=>{
  const files={[days]:apple,[google]:snapshot(460,1000),[cloud]:snapshot(180,2000)};
  const r=await run([],{files});assert.equal(r.slept,460);assert(!r.labels.some(l=>l.startsWith('сон ')));
  files[cloud]=snapshot(303,0);
  const latest=await run([],{files});assert.equal(latest.slept,303);assert(latest.labels.includes('сон 5:03'));
  const offline=await run([],{files,downloaded:false});assert.equal(offline.slept,460);assert(!offline.reads.includes(cloud));
 });
 await check('Local day recovery and unusable snapshots',async()=>{
  for(const suffix of ['','.previous','.tmp']){
   const r=await run([],{files:{[days+suffix]:apple,[google]:snapshot(null,100),[cloud]:{days:apple,generatedAt:'invalid'}}});
   assert.equal(r.slept,200);assert(r.labels.includes('сон 3:20'));
  }
  assert.equal((await run([],{files:{[days]:apple,[days+'.previous']:{[day]:{sleepMin:125}}}})).slept,200);
 });
 await check('Weather fallback marks time and suppresses old warnings and AQHI',async()=>{
  for(const timeout of [0,14000]){
   const cache={ts:fixed-45*60000,data:weatherData};
   const r=await run([],{cache,timeout});
   assert(r.labels.includes('на 11:15'));assert(!r.labels.some(l=>/Тайфун|AQHI|не бегай/.test(l)));
   for(const ts of [fixed-48*3600000,fixed-3*3600000,fixed+1000,'bad']){
    const expired=await run([],{cache:{ts,data:weatherData},timeout});
    assert.equal(expired.weather,null);assert(expired.labels.includes('Погода недоступна'));
   }
  }
 });
 await check('Previous calendar day expires even within 45 minutes',async()=>{
  const midnight=new Date(2026,9,12,0,5).getTime();
  class Night extends Date{constructor(...args){super(...(args.length?args:[midnight]))}static now(){return midnight}}
  const r=await run([],{clock:Night,cache:{ts:midnight-10*60000,data:weatherData}});
  assert.equal(r.weather,null);
 });
 await check('AQHI timeout cannot give old value a new timestamp',async()=>{
  const r=await run([],{timeout:5000,cache:{ts:fixed-2*3600000,data:weatherData}});
  assert.equal(r.weather.temp,21);assert.equal(r.weather.aqhi,null);
  assert.equal(r.storage['/docs/myday-weather-cache.json'].data.aqhi,null);
 });
 await check('Public source has no embedded account or credentials',async()=>{assert(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(source));assert(!/github_pat_|xox[baprs]-|BEGIN .*PRIVATE KEY/.test(source));assert(source.includes("args.widgetParameter || ''"))});
 console.log(checks+' MyDay checks passed. iPhone rendering and permissions require device verification.');
})().catch(e=>{console.error(e);process.exitCode=1});
