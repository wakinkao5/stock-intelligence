
const assert=require('node:assert/strict'), vm=require('node:vm');
const fs=require('node:fs');
const html=process.argv[1]==='-'?fs.readFileSync(0,'utf8'):fs.readFileSync('index.html','utf8');
const parts=html.slice(html.indexOf('const reports=['),html.indexOf('\nshowReport(3);'));
assert.ok(parts.length>1000);
const day='2026-12-14', today='2026-12-15';
const mk=(name,slot,at,excerpt)=>({date:day,slot,published_at:day+'T'+at+'+08:00',source:'ChatGPT 原始速報',headline:'台股'+name+'速報｜12/14（一）'+slot,excerpt,source_note:'原稿可公開摘錄，不是即時行情。'});
const rows=[
 mk('盤前','08:40','08:37:12','市場盤前觀察。'),
 mk('早盤','10:00','10:05:09','早盤觀察。'),
 mk('尾盤','13:00','13:02:01','尾盤觀察。'),
 mk('收盤','16:00','15:56:26','收盤觀察。')
];
const now=new Date(day+'T16:05:00+08:00');
const nodes=new Map();
const element=()=>({children:[],dataset:{},style:{},classList:{toggle(k,v){this.active=v;},remove(){}},append(...x){this.children.push(...x);},replaceChildren(){this.children=[]},querySelector(n){return this[n]??=element()}});
const document={getElementById(k){if(!nodes.has(k))nodes.set(k,element());return nodes.get(k)},createElement:element,querySelectorAll(){return nodes.get('timeline').children},querySelector(){return nodes.get('timeline').children.find(x=>x.classList.active)}};
const context=vm.createContext({document,console,Date,rows,testNow:now,
 repositoryData:'raw/',
 textNode:(tag,text,cls)=>Object.assign(element(),{tag,textContent:text,className:cls}),
 priorSession:()=> '2026-12-11',taipeiTime:()=>'13:30',taipeiDate:(x)=>x?new Date(+x+8*3600*1000).toISOString().slice(0,10):day, marketNumber:new Intl.NumberFormat('zh-TW'), fmtPct:x=>x, quoteColor:()=>'', outlookWeather:()=>'☁️',
 fetchJson:async(url)=>{const match=url.match(/chat-reports\/2026-12-(14|15)-(\d{4}).json$/);if(!match)throw Error('no official report');return rows.find(x=>x.slot.replace(':','')===match[2]);},
 marketFile:async()=>({data:{rows:[]}})});
(async()=>{
 await vm.runInContext(parts+'\nloadReports("2026-12-14",[],testNow);',context);
 for(let i=0;i<4;i++){
  nodes.get('timeline').children[i].onclick();
  assert.equal(nodes.get('report-title').textContent,rows[i].headline);
  let box=nodes.get('report-detail').children[0];
  assert.equal(box.children[2].textContent,rows[i].excerpt);
 }
 rows[0].published_at=day+'T08:53:33+08:00';
 await vm.runInContext('loadReports("2026-12-14",[],testNow)',context);
 nodes.get('timeline').children[0].onclick();
 assert.match(nodes.get('report-detail').children[0].children[1].textContent,/晚於 08:45，不計入預測成績/);
 rows[1].excerpt='<img src=x>';
 await vm.runInContext('loadReports("2026-12-14",[],testNow)',context);
 nodes.get('timeline').children[1].onclick();
 assert.equal(nodes.get('report-title').textContent,'尚無正式速報');
 await vm.runInContext('loadReports("2026-12-15",[],new Date("2026-12-15T09:10:00+08:00"))',context);
 nodes.get('timeline').children[0].onclick();
 assert.equal(nodes.get('report-detail').children.length,0);
 assert.equal(nodes.get('report-title').textContent,'尚無正式速報');
 const stale={date:day,slot:'13:00',executed_at:day+'T13:21:32+08:00',kind:'僅列前一交易日正式收盤',quotes:[
  {symbol:'TAIEX',value:36814.39,change_pct:-5.31,quote_at:'2026-12-11T13:30:00+08:00',source:'正式收盤'}],
  forecast:{status:'未鎖定'},verification:'等待正式收盤'};
 context.stale=stale;
 await vm.runInContext("officialReports=[stale]; chatOriginalReports={}; supplementalReports={}; renderReportTimeline(stale.date);showReport(2)",context);
 const tile=nodes.get('timeline').children[2];
 assert.equal(tile.querySelector('.wx').textContent,'待核對');
 assert.equal(tile.querySelector('.report-meta').textContent,'無當日行情');
 assert.match(nodes.get('report-detail').children[1].textContent,/前日參考.*2026-12-11/);
 await vm.runInContext("chatOriginalReports={'13:00':rows[2]};renderReportTimeline(stale.date);showReport(2)",context);
 assert.equal(tile.querySelector('.wx').textContent,'有原稿');
 assert.equal(nodes.get('report-title').textContent,rows[2].headline);
 const dated={...stale,quotes:[{...stale.quotes[0],quote_at:day+'T13:00:00+08:00',value:37000}]};
 context.dated=dated;
 await vm.runInContext("officialReports=[dated];renderReportTimeline(stale.date);showReport(2)",context);
 assert.equal(tile.querySelector('.wx').textContent,'37,000');
 assert.equal(nodes.get('report-detail').children.some(n=>(n.textContent||'').includes('前日參考')),false);
 console.log('4 homepage slots, cutoff, unsafe/stale originals, dated prior close and same-day slot quote passed');
})().catch(err=>{console.error(err);process.exitCode=1});
