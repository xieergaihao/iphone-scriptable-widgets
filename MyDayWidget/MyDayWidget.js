// MyDay v24 — Scriptable medium widget
// Work calendar, today's weather, next nonempty day when today's meetings are over.
// Set the exact calendar title in this field or in the widget Parameter.
const WORK_CALENDAR_NAME = String(args.widgetParameter || '').trim();
const DAYS_AHEAD = 7;
const WEATHER_CACHE_MINUTES = 45;
const LOCATION_CACHE_MINUTES = 180; // GPS — самое дорогое по батарее, берём редко
const RAIN_ALERT = 50;
const AQHI_STATION = 'Eastern'; // станция EPD: Eastern — Тин Хау / Куорри-Бэй
const AQHI_ALERT = 7;
const UV_ALERT = 8; // УФ показываем только от этого уровня (очень высокий)
const WIND_ALERT = 11; // м/с — сильный ветер
const TOMORROW_FROM_HOUR = 18; // с этого часа вторая строка — прогноз на завтра
const C = {bg:'#101922', mint:'#66DFCA', white:'#F3F7FB', muted:'#A6B9CA', amber:'#FFC17A', line:'#293B4C', chip:'#1D2B38'};
const fm = FileManager.local();
const cachePath = fm.joinPath(fm.documentsDirectory(), 'myday-weather-cache.json');
const now = new Date();

function txt(stack,value,size=11,color=C.white,bold=false){
  const t=stack.addText(String(value));
  t.font=bold?Font.semiboldSystemFont(size):Font.systemFont(size);
  t.textColor=new Color(color); t.lineLimit=1; t.minimumScaleFactor=0.65; return t;
}
function hhmm(date){const d=new Date(date);return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');}
function condition(code){if(code===0)return 'Ясно';if(code<=3)return 'Облачно';if(code<=48)return 'Туман';if(code<=67)return 'Дождь';if(code<=77)return 'Снег';if(code<=82)return 'Ливни';if(code<=86)return 'Снег';if(code>=95)return 'Гроза';return 'Погода';}
function dayStart(d){const v=new Date(d);v.setHours(0,0,0,0);return v;}
function addDays(d,n){const v=new Date(d);v.setDate(v.getDate()+n);return v;}
function dayLabel(d){
  const diff=Math.round((dayStart(d)-dayStart(now))/86400000);
  if(diff===1)return 'ЗАВТРА';
  return d.toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long'}).toUpperCase();
}
function calshow(date){return 'calshow:'+(Math.floor(new Date(date).getTime()/1000)-978307200);}
function excluded(e){
  const title=(e.title||'').trim().toLowerCase();
  if(e.isAllDay || /non[- ]working days?|out of office|ooo|holiday|праздник|нерабоч(ий|ие|ая)|отпуск|^canceled:|^cancelled:/.test(title))return true;
  // Встречи, которые ты отклонил
  const me=(e.attendees||[]).find(a=>a&&a.isCurrentUser);
  return !!(me && String(me.status||'').toLowerCase()==='declined');
}
// Ссылка на звонок из места, описания или URL встречи
function meetingLink(e){
  const text=[e.location,e.notes,e.url].filter(Boolean).join(' ');
  const m=text.match(/https?:\/\/(?:[\w-]+\.)?(?:zoom\.us\/(?:j|my|w)\/[^\s<>"')]+|meet\.google\.com\/[a-z0-9-]+|teams\.microsoft\.com\/l\/meetup-join\/[^\s<>"')]+|teams\.live\.com\/meet\/[^\s<>"')]+|app\.slack\.com\/huddle\/[^\s<>"')]+|telemost\.yandex\.ru\/j\/[^\s<>"')]+)/i);
  return m?m[0]:null;
}
function untilText(start){
  const min=Math.round((start-now)/60000);
  if(min<1||min>180)return null;
  if(min<60)return 'через '+min+' мин';
  const h=Math.floor(min/60),r=min%60;
  return 'через '+h+' ч'+(r?' '+r+' мин':'');
}
// Виджету iOS даёт ~30 с на всё: каждый внешний вызов ограничиваем по времени
function withTimeout(promise,ms,fallback){return Promise.race([promise,new Promise(res=>Timer.schedule(ms,false,()=>res(fallback)))]);}
function req(url,sec=6){const r=new Request(url);r.timeoutInterval=sec;return r;}
const HOME_POS={lat:22.282,lon:114.192}; // Тин Хау — если GPS не ответил
function readJSON(manager,path,recover=false){
  try{
    const paths=recover?[path,path+'.previous',path+'.tmp']:[path];
    const p=paths.find(x=>manager.fileExists(x));
    if(p){
      const obj=JSON.parse(manager.readString(p));
      if(obj&&typeof obj==='object'&&!Array.isArray(obj))return obj;
    }
  }catch(e){}
  return {};
}
function recent(ts,minutes){
  if(!Number.isFinite(ts))return false;
  const age=Date.now()-ts;
  return age>=0&&age<minutes*60000;
}
function cachedWeather(cache){
  const {ts,data}=cache;
  if(!recent(ts,180)||dayStart(ts).getTime()!==dayStart(new Date()).getTime())return null;
  if(!data||![data.temp,data.high,data.low,data.code,data.rain].every(Number.isFinite))return null;
  if(data.warnings&&!Array.isArray(data.warnings))return null;
  // Старые предупреждения и индекс воздуха не выдаём за текущие.
  return recent(ts,WEATHER_CACHE_MINUTES)?data:{...data,cachedAt:hhmm(ts),warnings:[],aqhi:null,uv:null};
}
async function getPosition(cache){
  const pos=cache.pos;
  const lastKnown=pos&&Number.isFinite(pos.lat)&&Number.isFinite(pos.lon)&&
    Number.isFinite(pos.ts)&&pos.ts<=Date.now()?pos:{...HOME_POS,ts:0};
  if(recent(lastKnown.ts,LOCATION_CACHE_MINUTES))return lastKnown;
  try{
    Location.setAccuracyToThreeKilometers();
    const p=await withTimeout(Location.current(),4000,null);
    if(!p)return lastKnown;
    return {lat:p.latitude,lon:p.longitude,ts:Date.now()};
  }catch(e){return lastKnown;}
}
// Сигналы Обсерватории Гонконга (тайфун, дождь, жара и т.п.)
async function hkWarnings(pos){
  if(!pos||pos.lat<22.1||pos.lat>22.6||pos.lon<113.8||pos.lon>114.5)return [];
  const r=await req('https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=en').loadJSON();
  const names={WTCSGNL:'Тайфун',WRAIN:'Ливень',WTS:'Гроза',WHOT:'Жара',WCOLD:'Холод',WMSGNL:'Муссон',WL:'Оползни',WTMW:'Цунами',WFROST:'Заморозки',WFNTSA:'Затопление'};
  return Object.keys(r||{}).filter(k=>names[k]).map(k=>{
    const code=String(r[k].code||'');
    let s=names[k];
    if(k==='WTCSGNL'){const n=code.match(/\d+/);if(n)s+=' T'+n[0];}
    if(k==='WRAIN'){s+={WRAINA:' янтарный',WRAINR:' красный',WRAINB:' чёрный'}[code]||'';}
    return s;
  });
}
// Индекс качества воздуха EPD (1–10+), только в Гонконге
async function hkAqhi(pos){
  if(!pos||pos.lat<22.1||pos.lat>22.6||pos.lon<113.8||pos.lon>114.5)return null;
  const list=await req('https://dashboard.data.gov.hk/api/aqhi-individual?format=json').loadJSON();
  const row=(list||[]).find(x=>x.station===AQHI_STATION)||(list||[])[0];
  const v=row?parseInt(String(row.aqhi),10):NaN;
  return Number.isFinite(v)?v:null;
}
async function getWeather(cache=readJSON(fm,cachePath)){
  const saved=cachedWeather(cache);
  // Кэш старого формата (без ветра) считаем устаревшим
  if(saved&&!saved.cachedAt&&saved.unit==='ms'&&saved.tmr&&'uv' in saved)return saved;
  try{
    const pos=await getPosition(cache);
    if(!pos)throw new Error('no position');
    const url='https://api.open-meteo.com/v1/forecast?latitude='+encodeURIComponent(pos.lat)+'&longitude='+encodeURIComponent(pos.lon)+'&current=temperature_2m,weather_code,relative_humidity_2m,wind_speed_10m&wind_speed_unit=ms&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,sunset,uv_index_max&forecast_days=2&timezone=auto';
    const r=await req(url,8).loadJSON();
    const d={temp:Math.round(r.current.temperature_2m),code:r.current.weather_code,high:Math.round(r.daily.temperature_2m_max[0]),low:Math.round(r.daily.temperature_2m_min[0]),rain:r.daily.precipitation_probability_max[0],wind:Math.round(r.current.wind_speed_10m),hum:Math.round(r.current.relative_humidity_2m),warnings:[],unit:'ms'};
    const D=r.daily;if(D.time&&D.time.length>1)d.tmr={high:Math.round(D.temperature_2m_max[1]),low:Math.round(D.temperature_2m_min[1]),rain:D.precipitation_probability_max[1],wind:Math.round(D.wind_speed_10m_max[1])};
    d.uv=r.daily.uv_index_max?Math.round(r.daily.uv_index_max[0]):null;
    const ss=r.daily.sunset&&r.daily.sunset[0];if(ss)d.sunset=String(ss).slice(11,16);
    const [w,aq]=await Promise.all([withTimeout(hkWarnings(pos).catch(()=>[]),5000,[]),withTimeout(hkAqhi(pos).catch(()=>null),5000,null)]);
    d.warnings=w||[];d.aqhi=aq;
    try{fm.writeString(cachePath,JSON.stringify({ts:Date.now(),data:d,pos}));}catch(e){}
    return d;
  }catch(e){return cachedWeather(cache);}
}
async function getAgenda(){
  if(!WORK_CALENDAR_NAME)throw new Error('Укажи имя календаря в Parameter');
  const calendars=await Calendar.forEvents();
  const selected=calendars.filter(c=>c.title.toLowerCase()===WORK_CALENDAR_NAME.toLowerCase());
  if(!selected.length)throw new Error('Выбранный календарь не найден');
  const first=dayStart(now), end=addDays(first,DAYS_AHEAD+1);
  const items=await CalendarEvent.between(first,end,selected);
  const seen=new Set();
  const valid=items.filter(e=>{
    if(excluded(e))return false;
    const key=e.identifier+'|'+e.startDate.getTime();
    if(seen.has(key))return false;seen.add(key);return true;
  }).sort((a,b)=>a.startDate-b.startDate);
  const todayAll=valid.filter(e=>e.startDate>=first && e.startDate<addDays(first,1));
  const tomorrowFirst=valid.find(e=>e.startDate>=addDays(first,1) && e.startDate<addDays(first,2))||null;
  const todayUpcoming=todayAll.filter(e=>e.endDate>now);
  if(todayUpcoming.length)return {date:first,events:todayUpcoming,count:todayAll.length,isToday:true,todayAll,tomorrowFirst};
  for(let offset=1;offset<=DAYS_AHEAD;offset++){
    const d=addDays(first,offset), next=addDays(d,1);
    const dayEvents=valid.filter(e=>e.startDate>=d && e.startDate<next);
    if(dayEvents.length)return {date:d,events:dayEvents,count:dayEvents.length,isToday:false,todayAll};
  }
  return {date:first,events:[],count:todayAll.length,isToday:true,finished:todayAll.length>0,todayAll};
}
// Свободное окно до следующей встречи (с текущего момента или с конца текущей)
function dur(min){const h=Math.floor(min/60),m=min%60;return [h?h+' ч':'',m||!h?m+' мин':''].filter(Boolean).join(' ');}
function freeWindow(agenda){
  if(!agenda||!agenda.isToday)return null;
  const active=agenda.events.filter(e=>e.startDate<=now&&e.endDate>now)
    .sort((a,b)=>b.endDate-a.endDate)[0];
  const next=agenda.events.find(e=>e.startDate>now);
  if(!next)return null;
  const from=active?active.endDate:now;
  const min=Math.round((next.startDate-from)/60000);
  if(min<15)return null;
  return (active?'после: окно ':'свободно ')+dur(min);
}
// Следующее обновление: ближайшее начало/конец встречи, но не реже чем раз в 30 мин
function nextRefresh(agenda){
  let t=Date.now()+30*60000;
  if(agenda){
    for(const e of agenda.todayAll||[]){
      for(const b of [e.startDate.getTime(),e.endDate.getTime()]){
        if(b>Date.now()+60000&&b<t)t=b+5000;
      }
    }
  }
  return new Date(t);
}

// Есть ли новая версия скриптов на GitHub (проверка раз в 6 часов)
async function updateAvailable(){
  try{
    const dir=fm.documentsDirectory();
    const statePath=fm.joinPath(dir,'updater-state.json'), checkPath=fm.joinPath(dir,'updater-check.json');
    const state=readJSON(fm,statePath), check=readJSON(fm,checkPath);
    const validSha=s=>typeof s==='string'&&/^[0-9a-f]{40}$/.test(s);
    if(!validSha(state.sha))return false;
    // Успешная установка сама проверяет версию и отменяет более старую проверку.
    const installed=typeof state.at==='string'?Date.parse(state.at):NaN;
    const checked=validSha(check.sha)&&recent(check.ts,360);
    if(recent(installed,360)&&(!checked||installed>=check.ts))return false;
    if(checked)return check.sha!==state.sha;
    const r=new Request('https://api.github.com/repos/xieergaihao/iphone-scriptable-widgets/commits/main');
    r.headers={'Accept':'application/vnd.github.sha'};r.timeoutInterval=4;
    const sha=(await r.loadString()).trim();
    if(!validSha(sha))return false;
    try{fm.writeString(checkPath,JSON.stringify({ts:Date.now(),sha}));}catch(e){}
    return sha!==state.sha;
  }catch(e){return false;}
}
// Сон за прошлую ночь из виджета «Тело»
function lastSleep(){
  const dir=fm.joinPath(fm.documentsDirectory(),'BodyWidget-data-v1');
  const key=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(now.getDate()).padStart(2,'0');
  const snapshotTime=g=>{
    if(!g.days||typeof g.days!=='object'||Array.isArray(g.days)||!Object.keys(g.days).length)return 0;
    return Date.parse(g.generatedAt)||0;
  };
  // Тот же приоритет, что у «Тела», без скачивания файла из iCloud.
  let google=readJSON(fm,fm.joinPath(dir,'google.json'),true);
  try{
    const ic=FileManager.iCloud(), path=ic.joinPath(ic.documentsDirectory(),'BodyWidget-google.json');
    if(ic.fileExists(path)&&(!ic.isFileDownloaded||ic.isFileDownloaded(path))){
      const cloud=readJSON(ic,path);
      if(snapshotTime(cloud)>snapshotTime(google))google=cloud;
    }
  }catch(e){}
  function minutes(day){
    const n=day&&day.sleepMin;
    return Number.isFinite(n)&&n>0&&n<=1440?Math.round(n):null;
  }
  const sleep=snapshotTime(google)?minutes(google.days[key]):null;
  return sleep??minutes(readJSON(fm,fm.joinPath(dir,'days.json'),true)[key]);
}
const SLEEP_ALERT=360; // меньше 6 часов — показываем в шапке
const widget=new ListWidget();
widget.backgroundColor=new Color(C.bg);widget.setPadding(10,13,9,13);
widget.url=calshow(now);
let agenda=null, agendaError=null;
try{agenda=await withTimeout(getAgenda(),8000,null);if(!agenda)throw new Error('Календарь не ответил вовремя');}catch(e){agendaError=e.message||'Нет доступа к календарю';}
// Счётчик встреч — в шапке, а не отдельной колонкой
let counterLine='';
if(!agendaError){
  if(agenda.isToday&&agenda.events.length&&agenda.events.length<agenda.count)counterLine='осталось '+agenda.events.length+' из '+agenda.count;
  else if(!agenda.isToday&&dayStart(agenda.date)-dayStart(now)===86400000)counterLine='завтра '+agenda.count+' встр.';
  else counterLine=agenda.count+' встр.';
}
const head=widget.addStack();head.centerAlignContent();
const ico=head.addImage(SFSymbol.named('calendar').image);ico.imageSize=new Size(14,14);ico.tintColor=new Color(C.mint);
head.addSpacer(6);txt(head,'Мой день',13,C.white,true);
const slept=lastSleep();
if(slept!=null&&slept<SLEEP_ALERT){head.addSpacer(6);txt(head,'сон '+Math.floor(slept/60)+':'+String(slept%60).padStart(2,'0'),10,C.amber,true);}
const hasUpdate=await withTimeout(updateAvailable(),5000,false);
if(hasUpdate){head.addSpacer(6);const ub=head.addStack();ub.url='scriptable:///run/Updater';
  const ui=ub.addImage(SFSymbol.named('arrow.down.circle.fill').image);ui.imageSize=new Size(11,11);ui.tintColor=new Color(C.amber);ub.addSpacer(2);txt(ub,'обновить',10,C.amber,true);}
head.addSpacer();
if(!hasUpdate)txt(head,now.toLocaleDateString('ru-RU',{day:'numeric',month:'short'}),10,C.muted);
if(counterLine){if(!hasUpdate)head.addSpacer(8);txt(head,counterLine,10,C.mint,true);}
widget.addSpacer(5);
const weatherCache=readJSON(fm,cachePath);
const weather=await withTimeout(getWeather(weatherCache),14000,null)??cachedWeather(weatherCache);
if(weather){
  // Строка 1: крупная температура, состояние и диапазон; справа — завтра
  const a=widget.addStack();a.centerAlignContent();
  txt(a,weather.temp+'°',24,C.white,true);a.addSpacer(8);
  const cond=a.addStack();cond.layoutVertically();
  txt(cond,weather.cachedAt?'на '+weather.cachedAt:condition(weather.code),12,weather.cachedAt?C.amber:C.white,true);
  txt(cond,'↑'+weather.high+'°  ↓'+weather.low+'°',10,C.muted);
  a.addSpacer();
  if(weather.tmr){
    const t=weather.tmr,tb=a.addStack();tb.layoutVertically();
    txt(tb,'Завтра',10,C.muted,true);
    const tr=tb.addStack();tr.centerAlignContent();
    txt(tr,t.high+'°/'+t.low+'°',12,C.white,true);tr.addSpacer(6);
    const ui=tr.addImage(SFSymbol.named('umbrella.fill').image);ui.imageSize=new Size(10,10);ui.tintColor=new Color(t.rain>=RAIN_ALERT?C.amber:C.muted);
    tr.addSpacer(3);txt(tr,t.rain+'%',11,t.rain>=RAIN_ALERT?C.amber:C.white,true);
  }
  widget.addSpacer(5);
  const warn=(weather.warnings||[]).concat(weather.aqhi>=AQHI_ALERT?['воздух '+weather.aqhi+' — не бегай на улице']:[]).join(' · ');
  if(warn){txt(widget,'⚠ '+warn,10,C.amber,true);widget.addSpacer(3);}
  // Строка 2: показатели-плашки, равномерно на всю ширину
  const chips=[['umbrella.fill',weather.rain+'%',weather.rain>=RAIN_ALERT?C.amber:C.white]];
  if(weather.hum!=null)chips.push(['humidity.fill',weather.hum+'%',C.white]);
  if(weather.aqhi!=null)chips.push(['aqi.medium','AQHI '+weather.aqhi,weather.aqhi>=AQHI_ALERT?C.amber:weather.aqhi<=3?C.mint:C.white]);
  if(weather.uv!=null&&weather.uv>=UV_ALERT&&now.getHours()<17)chips.push(['sun.max.fill','УФ '+weather.uv,C.amber]);
  if(weather.sunset)chips.push(['sunset.fill',weather.sunset,C.white]);
  const row=widget.addStack();row.centerAlignContent();
  chips.forEach((c,i)=>{
    if(i)row.addSpacer();
    const ch=row.addStack();ch.centerAlignContent();ch.backgroundColor=new Color(C.chip);ch.cornerRadius=8;ch.setPadding(2,6,2,6);
    const im=ch.addImage(SFSymbol.named(c[0]).image);im.imageSize=new Size(11,11);im.tintColor=new Color(c[2]===C.white?C.muted:c[2]);
    ch.addSpacer(4);txt(ch,c[1],11,c[2],true);
  });
}
else{txt(widget,'Погода недоступна',11,C.amber);txt(widget,'Проверь геолокацию',9,C.muted);}
widget.addSpacer(5);
if(agendaError){txt(widget,agendaError,10,C.amber);txt(widget,'Проверь доступ Scriptable к календарю',9,C.muted);}
else if(!agenda.events.length){txt(widget,agenda.finished?'Сегодня все встречи завершены':'В ближайшие 7 дней встреч нет',11,C.white);txt(widget,'Нажми, чтобы открыть календарь',9,C.muted);}
else{
  const hdr=widget.addStack();hdr.centerAlignContent();
  const more=agenda.events.length>3?' · ещё '+(agenda.events.length-3):'';
  txt(hdr,(agenda.isToday?'СЕГОДНЯ':dayLabel(agenda.date))+more,9,C.mint,true);
  hdr.addSpacer();
  const fw=freeWindow(agenda);
  if(fw)txt(hdr,fw,9,C.amber,true);
  widget.addSpacer(3);
  let firstUpcoming=true;
  for(const e of agenda.events.slice(0,3)){
    const link=meetingLink(e);
    const line=widget.addStack();line.centerAlignContent();
    line.url=link||calshow(e.startDate);
    const bar=line.addStack();bar.size=new Size(3,14);bar.cornerRadius=1.5;bar.backgroundColor=e.calendar&&e.calendar.color?e.calendar.color:new Color(C.mint);
    line.addSpacer(7);
    // Время в одну строку: «09:00 –10:00» или «09:00 через 25 мин»
    const times=line.addStack();times.bottomAlignContent();times.size=new Size(92,0);
    const active=agenda.isToday&&e.startDate<=now&&e.endDate>now;
    const soon=agenda.isToday&&!active&&firstUpcoming?untilText(e.startDate):null;
    if(agenda.isToday&&!active)firstUpcoming=false;
    txt(times,active?'СЕЙЧАС':hhmm(e.startDate),11,active?C.mint:C.white,true);
    times.addSpacer(3);
    txt(times,soon||'–'+hhmm(e.endDate),9,soon?C.amber:C.muted);
    times.addSpacer();
    line.addSpacer(4);
    txt(line,e.title||'Без названия',11,C.white,true);
    line.addSpacer();
    if(link){const v=line.addImage(SFSymbol.named('video.fill').image);v.imageSize=new Size(13,13);v.tintColor=new Color(C.mint);}
    if(e!==agenda.events[2])widget.addSpacer(3);
  }
  // Внизу — первая встреча завтра, только если сегодня осталось ≤2 встреч (иначе не влезает)
  if(agenda.isToday&&agenda.events.length<=2&&agenda.tomorrowFirst){
    const t=agenda.tomorrowFirst;
    txt(widget,'Завтра первая: '+hhmm(t.startDate)+' · '+(t.title||'Без названия'),9,C.muted);
  }
}
widget.refreshAfterDate=nextRefresh(agenda);
Script.setWidget(widget);
if(config.runsInApp)await widget.presentMedium();
Script.complete();
