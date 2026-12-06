const currency = n => 'NT$' + Math.round(n).toLocaleString('zh-TW');
const units = n => n.toLocaleString('zh-TW', {maximumFractionDigits:4});
const SPECIAL = /債券|美股|海外|全球|槓桿|反向|主動式|月領\s*\d|保證|一定賺|零風險|同成分|低波|少跌|低風險|跌幅|最大回撤|重疊|季配|年配|手續費|證交稅|交易成本|總報酬|含息報酬/;
export function intent(raw) {
  const value=String(raw).normalize('NFKC').trim().replace(/\s+/g,' ');
  const unsupported=[...new Set(value.match(new RegExp(SPECIAL.source,'g'))||[])];
  const existing=[...new Set((value.match(/(?<![\d.])0\d{3,5}A?(?![\d.])/gi)||[]).map(s=>s.toUpperCase()))];
  const monthly=/(?:月配|月月|每月[想要都固定 ]*領|每個月[想要都固定 ]*領)/.test(value);
  const stable=/穩|穩定|起伏|忽高忽低/.test(value);
  const income=/高股息|高息|領息|現金流|配息多|領得多|配得多/.test(value);
  const higher=/配息多|領得多|配得多|現金流優先|高配息優先/.test(value);
  if (/(?:不要|不想|不考慮|排除|避免|拒絕|不一定要).{0,6}(?:月配|高股息|高息|台股|ETF)/.test(value)) unsupported.push('排除或不限定的條件');
  const amountText=value.match(/(?:新台幣|台幣|投入|預算|本金|換股金額|可用資金)\s*(?:約|大約|有|是|為|要|[:：])?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(萬|千|元)?/);
  const budget=amountText?Number(amountText[1].replaceAll(',',''))*({萬:10000,千:1000}[amountText[2]]||1):null;
  const budgetAmbiguous=/預算|投入|本金|換股金額|可用資金/.test(value)&&!amountText;
  if (budgetAmbiguous || budget!==null&&(!Number.isSafeInteger(budget)||budget<1||budget>1e9)) unsupported.push('金額格式（例如「預算60萬」）');
  // Avoid silently ignoring edited user conditions. Return the unmatched clauses.
  const unresolved=value.split(/[，,。；;、\n]+/).filter(v=>v.trim())
    .filter(v=>!/(?:月配|月月|每月.{0,5}領|每個月.{0,5}領|配息.*穩|穩.*配息|起伏|忽高忽低|高股息|高息|領息|現金流|配息多|領得多|配得多|只看台股|預算|投入|本金|可用資金|現在有|原持|持有|想把|ETF|資金|換股金額)/i.test(v))
    .map(v=>v.trim()).filter(Boolean).slice(0,4);
  return {value,existing,monthly,stable,income,higher,budget,unsupported,unresolved,recognized:monthly||stable||income};
}
function metrics(fund) {
  return {...fund,estimateRatio:fund.close>0?fund.amount/fund.close:null};
}
function validSnapshot(data) {
  return data?.version===2 && Number.isInteger(data.months) && data.months>0 && data.months<=12 &&
    /^\d{4}-\d\d-\d\d$/.test(data.asOf) && typeof data.start==='string' && typeof data.end==='string' &&
    Array.isArray(data.funds) && data.funds.length>=10 &&
    data.funds.every(f=>/^\d{4,6}A?$/.test(f.code)&&typeof f.name==='string'&&Number.isInteger(f.paidMonths)&&f.paidMonths>0&&f.paidMonths<=data.months&&Number.isInteger(f.times)&&f.times>=f.paidMonths&&Number.isFinite(f.amount)&&f.amount>0&&Number.isFinite(f.swing)&&f.swing>=0);
}
export function recommend(data, question, today) {
  const p=intent(question);
  if (!validSnapshot(data)) return {p,error:'資料不足，先不推薦。'};
  const days=(Date.parse(today)-Date.parse(data.asOf))/86400000;
  if (!Number.isFinite(days)||days>7||days<0) return {p,error:'資料版本已過期或日期不符，先不推薦。'};
  if (p.unsupported.length||p.unresolved.length) return {p,error:'這版無法可靠判斷：'+[...p.unsupported,...p.unresolved].join('、')+'。我先不替你硬排。'};
  if (!p.recognized) return {p,error:'你想優先月月入帳、金額變動小，還是現金流多一些？'};
  if (p.higher && p.stable) return {p,error:'你同時提到配息多和穩定。想優先哪一個？'};
  const funds=data.funds.map(f=>metrics(f,data.months));
  const base=funds.filter(f=>p.existing.includes(f.code));
  let options=funds.filter(f=>!p.existing.includes(f.code) && (!p.income||f.incomeFocus) && (!p.monthly||f.monthly===true));
  const quoteDate=options.map(f=>f.closeDate).filter(Boolean).sort().at(-1);
  const commonQuote=quoteDate&&[...options,...base].every(f=>f.closeDate===quoteDate&&f.close>0);
  if(p.higher&&options.length&&!commonQuote) return {p,error:'缺少同日收盤價，不能用同筆金額比較歷史配息。'};
  // Dates and payments observed in the period, not a promise about future distributions.
  const order=(a,b)=>p.higher ? b.estimateRatio-a.estimateRatio :
    p.stable ? a.swing-b.swing || b.paidMonths-a.paidMonths : b.paidMonths-a.paidMonths || a.swing-b.swing;
  options=options.sort((a,b)=>order(a,b)||a.code.localeCompare(b.code)).slice(0,3);
  return {p,base,options,commonQuote,missing:p.existing.filter(code=>!base.some(f=>f.code===code))};
}

const storeKey='stock-intelligence.etf-study.question.v1';
const title=(tag,text,cl)=>{const e=document.createElement(tag);e.textContent=text;if(cl)e.className=cl;return e;};
const el=(id)=>document.getElementById(id);
const official='https://www.twse.com.tw/zh/ETFortune/etfInfo/';
function draw(result,data,output) {
  output.replaceChildren();
  if(result.error){output.append(title('p',result.error,'study-alert'));return;}
  const {p,base,options,commonQuote,missing}=result;
  output.append(title('p','採用條件：'+['上市台股股票 ETF',p.monthly?'公告有按月評估／分配機制':'不限配息頻率',p.income?'股息策略':'',p.higher?'優先比較同額歷史現金':p.stable?'優先選每月歷史配息變動小':'按發放月數及歷史配息穩定度比較'].filter(Boolean).join('｜'),'etf-rules'));
  if(missing.length)output.append(title('p','試用資料沒有 '+missing.join('、')+' 的可比紀錄，不會代填原持股。','study-alert'));
  if(!options.length)output.append(title('p','沒有符合條件且資料足夠的其他標的。','study-alert'));
  const grid=title('div','','etf-results');
  [...base,...options].forEach(f=>{
    const baseline=base.includes(f);
    const tile=title('article','',baseline?'etf-result etf-baseline':'etf-result');
    tile.append(title('span',baseline?'原持股':'符合條件的候選','pill'),title('h3',f.code+' '+f.name));
    const reason=baseline?'留作比較基準。':p.higher?'以同一筆錢和同日收盤價換算，這段期間的歷史現金較多。':
      p.stable?'這段期間每月配息的金額起伏較小，未發放的月份也算進去。':
      '這段期間有較多月份實際發放；發放月數相同時，比每月金額起伏。';
    tile.append(title('p',reason));
    const list=title('dl','');
    for(const [label,val] of [
      ['實際發放',f.paidMonths+'/'+data.months+' 個月，共 '+f.times+' 次'],
      ['每單位累計配息',units(f.amount)+' 元'],
      ['每月配息金額起伏',Number.isFinite(f.swing)?Math.round(f.swing*100)+'%（越低越平穩）':'未能計算'],
      ['同額歷史配息換算',commonQuote&&p.budget!==null&&f.close>0?currency(Math.floor(p.budget/f.close)*f.amount)+'（'+f.closeDate+' 收盤 '+units(f.close)+' 元）':'未試算']
    ]) {list.append(title('dt',label),title('dd',val));}
    tile.append(list,title('p','取捨：'+(f.paidMonths===data.months?'這段期間每月都有發放，未來不保證。':'曾有 '+(data.months-f.paidMonths)+' 個月未發放。')+' 這裡只比現金，不代表含息報酬。','small muted'));
    if (f.index&&f.index!=='不適用')tile.append(title('p','追蹤：'+f.index,'small muted'));
    const link=title('a','查證交所原始資料');link.href=official+f.code;link.target='_blank';link.rel='noopener noreferrer';tile.append(link);
    grid.append(tile);
  });
  output.append(grid,title('p','比較區間 '+data.start+' 至 '+data.end+'｜資料整理 '+data.asOf+'。同額換算是用一個時點的價格換算可買整股數，再乘歷史配息，不是回測，也不是預估未來收入；未含手續費、稅費。總報酬、最大跌幅、持股重疊尚未接入。','small muted'));
}
async function init(){
  const view=el('etf-study-form');
  if(!view)return;
  const textarea=el('etf-question'), output=el('etf-recommendation'), button=el('etf-submit'), rev=el('etf-stamp'), refresh=el('etf-refresh');
  const remember=el('etf-remember');
  const get=()=>{try{return localStorage.getItem(storeKey)||'';}catch{return '';}};
  const save=(v)=>{try{v?localStorage.setItem(storeKey,v):localStorage.removeItem(storeKey);}catch{}};
  const saved=get(); if(saved){textarea.value=saved;remember.checked=true;}
  remember.addEventListener('change',()=>{if(!remember.checked)save('');});
  let data, loading=false;
  const taipei=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date());
  const load=async()=>{
    const response=await fetch('./data/etf-study.json',{cache:'no-store',signal:AbortSignal.timeout(9000)});
    if(!response.ok)throw Error('fetch');
    const next=await response.json();if(!validSnapshot(next))throw Error('schema');
    if(data&&data.asOf>next.asOf)throw Error('older data');data=next;
    rev.textContent='已發布資料：'+data.asOf;
  };
  const run=async(reload)=>{
    if(loading)return; loading=true; button.disabled=true;refresh.disabled=true;
    output.replaceChildren(title('p','正在查核資料…'));
    try{
      if(reload||!data)await load();
      const q=textarea.value.trim();
      if(q&&remember.checked)save(q);
      if(!q){output.replaceChildren(title('p','請先寫下你想找什麼。'));return;}
      draw(recommend(data,q,taipei()),data,output);
    }catch{output.replaceChildren(title('p','暫時讀不到已發布的 ETF 資料，沒有產生推薦。','study-alert'));}
    finally{loading=false;button.disabled=false;refresh.disabled=false;}
  };
  view.addEventListener('submit',e=>{e.preventDefault();void run(true);});
  refresh.addEventListener('click',()=>void run(true));
  el('etf-example').addEventListener('click',()=>{textarea.value='我持有 00929，想找台股月配 ETF，配息穩一點，預算60萬';textarea.focus();});
}
if(typeof document!=='undefined')void init();

/** Explicit selections take precedence: filters constrain only suggested slots. */
export function compareSelection(data, input, today) {
  if (!validSnapshot(data)) return {error:'ETF 資料暫時不足，未產生比較。'};
  const age=(Date.parse(today)-Date.parse(data.asOf))/86400000;
  if(!Number.isFinite(age)||age<0)return {error:'資料日期不符，未產生比較。'};
  const table=new Map(data.funds.map(f=>[f.code,metrics(f)]));
  const base=table.get(input.base);
  if(!base)return {error:'先選一檔 ETF 當比較基準。'};
  const slots=Array.isArray(input.slots)?input.slots.slice(0,3):[];
  const requested=slots.filter(Boolean);
  if(!requested.length)return {error:'至少選一格：自己挑一檔，或讓系統推薦。'};
  const picks=requested.filter(s=>s!=='auto');
  if(new Set([base.code,...picks]).size!==1+picks.length)return {error:'基準與比較格不可選同一檔。'};
  if(picks.some(s=>!table.has(s)))return {error:'自選 ETF 不在已核實的資料裡。'};
  const budget=input.budget===''||input.budget==null?null:Number(input.budget);
  if(budget!==null&&(!Number.isSafeInteger(budget)||budget<1||budget>1e9))return {error:'金額請輸入新台幣整數，例如 600000。'};
  const flags=new Set(input.flags||[]);
  const autoCount=requested.length-picks.length;
  const hardFreq=['monthly','quarterly','annual'].filter(key=>flags.has(key));
  const excluded=new Set([base.code,...picks]);
  const pool=[...table.values()].filter(f=>!excluded.has(f.code)&&
    (!hardFreq.length||hardFreq.includes(f.cycle||(f.monthly?'monthly':'unknown')))&&
    (!flags.has('high-dividend')||f.incomeFocus));
  const fixed=[base,...picks.map(x=>table.get(x))];
  const sameDay=(a,b)=>a.close>0&&b.close>0&&/^\d{4}-\d\d-\d\d$/.test(a.closeDate)&&a.closeDate===b.closeDate;
  const matched=flags.has('cash')?pool.filter(f=>fixed.every(x=>sameDay(f,x))):pool;
  const byOrder=(funds,key,desc)=>funds.sort((a,b)=>(desc?b[key]-a[key]:a[key]-b[key])||a.code.localeCompare(b.code));
  const inverse=(funds,key,desc)=>new Map(byOrder([...funds],key,desc).map((f,i,rows)=>[f.code,1-i/Math.max(1,rows.length-1)]));
  const weights=flags.has('stable')||flags.has('cash')?[...flags].filter(x=>x==='stable'||x==='cash'):['stable'];
  const cashValues=matched.filter(f=>f.close>0).map(f=>({...f,cashScore:budget===null?f.estimateRatio:Math.floor(budget/f.close)*f.amount}));
  const ranks={stable:inverse(matched,'swing',false),cash:inverse(cashValues,'cashScore',true)};
  const score=f=>weights.reduce((a,key)=>a+(ranks[key].get(f.code)??0),0)/weights.length;
  const candidates=(age<=7?[...matched]:[]).sort((a,b)=>score(b)-score(a)||a.code.localeCompare(b.code)).slice(0,autoCount);
  const cause=autoCount>candidates.length?(age>7?'資料快照超過 7 天，暫停自動推薦；自選仍可回看。':'符合所選條件且資料足夠的候選不足，沒有放寬條件。'):null;
  let ix=0;
  const columns=[{fund:base,kind:'基準'},...requested.flatMap(code=>{
    if(code==='auto'){
      const f=candidates[ix++];
      if(!f)return [];
      const reason=weights.map(key=>key==='stable'?'每月現金起伏 '+Math.round(f.swing*100)+'%':budget===null?'歷史配息 ÷ 同日收盤價 '+(f.estimateRatio*100).toFixed(2)+'%':'同額歷史配息換算 '+currency(Math.floor(budget/f.close)*f.amount)).join('、');
      const tradeoff=f.paidMonths<data.months?'樣本中有 '+(data.months-f.paidMonths)+' 個月未發放。':'樣本中每個月有發放，未來仍不保證。';
      return [{fund:f,kind:'系統推薦',reason,tradeoff}];
    }
    return [{fund:table.get(code),kind:'自選'}];
  })];
  const sameQuote=columns.every(v=>sameDay(v.fund,base));
  const flagsText=[...hardFreq.map(v=>({monthly:'月配',quarterly:'季配',annual:'年配'})[v]),...(flags.has('high-dividend')?['股息策略']:[]),...(flags.has('stable')?['配息較穩']:[]),...(flags.has('cash')?['同額歷史配息較多']:[])];
  return {columns,budget,sameQuote,cause,flagsText,age,weights};
}

function drawComparison(result,data,out) {
  out.replaceChildren();
  if(result.error){out.append(title('p',result.error,'study-alert'));return;}
  const {columns,budget,sameQuote,flagsText,cause,age,weights}=result;
  if(cause)out.append(title('p',cause,'study-alert'));
  if(age>7)out.append(title('p','以下是歷史快照，不是最新市價或配息。','study-alert'));
  const wrapper=title('div','','etf-table-scroll');wrapper.tabIndex=0;wrapper.setAttribute('role','region');wrapper.setAttribute('aria-label','ETF 並排比較，可左右滑動');
  const table=title('table','','etf-compare-table');
  const cap=title('caption','ETF 並排比較｜'+data.start+' 至 '+data.end);table.append(cap);
  const head=title('thead','');const header=title('tr','');header.append(title('th','比較項目'));
  columns.forEach(({fund,kind})=>{const th=title('th','');th.scope='col';th.append(title('small',kind),title('strong',fund.code+' '+fund.name));header.append(th);});
  head.append(header);table.append(head);
  const body=title('tbody','');
  function row(label,fn){
    const tr=title('tr','');const th=title('th',label);th.scope='row';tr.append(th);
    for (const col of columns){const td=title('td','');const value=fn(col); if(value instanceof Node)td.append(value);else td.textContent=value;tr.append(td);}
    body.append(tr);
  }
  const closeText=(v,date)=>v>0&&date?units(v)+' 元｜'+date:'資料未確認';
  row('收盤市價',({fund:f})=>closeText(f.close,f.closeDate));
  row('每單位淨值',({fund:f})=>closeText(f.nav,f.navDate));
  row('公告配息週期',({fund:f})=>({monthly:'按月評估',quarterly:'按季評估',annual:'按年評估'})[f.cycle||(f.monthly?'monthly':'unknown')]||'未確認週期');
  row('歷史發放',({fund:f})=>f.paidMonths+'/'+data.months+' 個月，共 '+f.times+' 次');
  row('每單位歷史配息',({fund:f})=>units(f.amount)+' 元');
  row('每月配息起伏',({fund:f})=>Math.round(f.swing*100)+'%（越低越穩）');
  row('同一筆錢可買股數',({fund:f})=>budget===null?'尚未輸入金額':sameQuote?units(Math.floor(budget/f.close))+' 股':'缺少同日收盤價');
  row('同額歷史配息換算',({fund:f})=>budget===null?'尚未輸入金額':sameQuote?currency(Math.floor(budget/f.close)*f.amount):'不跨日比較');
  row('理由與取捨',({reason,tradeoff,kind})=>reason?reason+'。'+tradeoff:kind==='基準'?'原持股或用來比較的 ETF。':'你自行選擇，保留比較。');
  row('原始資料',({fund:f})=>{const a=title('a','查 '+f.code+' 官方資料');a.href=official+f.code;a.target='_blank';a.rel='noopener noreferrer';return a;});
  table.append(body);wrapper.append(table);
  out.append(title('p','推薦條件：'+(flagsText.join('、')||'未限定週期，按配息起伏排序')+(weights.length>1?'（穩定度與同額配息採同權重）':'')+'。條件只篩選系統推薦欄，不會移除自選。','small etf-rules'),wrapper,
    title('p','資料整理：'+data.asOf+'。用同一天收盤市價估可買整股，再乘同期間歷史配息，不是未來收入、不是投資報酬，也未含交易費用。淨值不作為買入價格。','small muted'));
}

export function resolveTypedEtf(raw, codes) {
  const key=String(raw??'').normalize('NFKC').trim().toUpperCase();
  if(!key)return {key:'',state:'empty'};
  return /^0\d{3,5}[A-Z]?$/.test(key)&&codes.has(key)
       ? {key,state:'matched'}:{key,state:'unknown'};
}

async function attachCompare() {
  const form=el('etf-compare-form');if(!form)return;
  const status=el('etf-compare-status'), out=el('etf-compare-output');
  const ids=['etf-base','etf-slot-1','etf-slot-2','etf-slot-3'];
  const selectors=ids.map(el), typed=ids.map(id=>el(id+'-code')), hints=ids.map(id=>el(id+'-code-hint'));
  const submit=el('etf-compare-run'), example=el('etf-compare-example'), reload=el('etf-compare-reload');
  const budget=el('etf-compare-budget');
  let data, loading, available=new Set();
  function setReady(b){[...selectors,...typed].filter(Boolean).forEach(s=>s.disabled=!b);submit.disabled=!b;example.disabled=!b;}
  function clearInput(i){
    if(!typed[i])return;
    typed[i].value='';typed[i].removeAttribute('aria-invalid');hints[i].textContent='';
  }
  function syncTyped(i, showError=false, normalize=false){
    if(!typed[i])return true;
    const {key,state}=resolveTypedEtf(typed[i].value,available);
    if(normalize)typed[i].value=key;
    selectors[i].value=state==='matched'?key:'';
    const invalid=showError&&state==='unknown';
    if(invalid)typed[i].setAttribute('aria-invalid','true');else typed[i].removeAttribute('aria-invalid');
    hints[i].textContent=invalid?'本版找不到這個 ETF 代號，請核對或用下拉選擇。':'';
    return state!=='unknown';
  }
  typed.forEach((field,i)=>{
    if(!field)return;
    field.addEventListener('input',()=>syncTyped(i));
    field.addEventListener('blur',()=>{if(field.value)syncTyped(i,false,true);});
    selectors[i].addEventListener('change',()=>clearInput(i));
  });
  async function load(){
    if(loading)return loading;
    loading=(async()=>{
      reload.disabled=true;
      try{
        const res=await fetch('./data/etf-study.json',{cache:'no-store',signal:AbortSignal.timeout(9000)});
        if(!res.ok)throw Error('fetch');
        const next=await res.json();if(!validSnapshot(next)||data&&data.asOf>next.asOf)throw Error('data');
        data=next;
        available=new Set(data.funds.map(f=>f.code));
        selectors.forEach((s,i)=>{
          const old=s.value;
          s.replaceChildren(new Option(i?'不使用':'請選一檔 ETF',''));
          if(i)s.add(new Option('系統推薦','auto'));
          for (const f of data.funds) s.add(new Option(f.code+' '+f.name,f.code));
          if([...s.options].some(op=>op.value===old))s.value=old;
          if(typed[i]?.value)syncTyped(i,true);
        });
        setReady(true);
        status.textContent='已發布資料：'+data.asOf;
        return true;
      }catch{
        if(!data)setReady(false);
        status.textContent='讀取更新失敗。'+(data?'仍顯示 '+data.asOf+' 的舊資料。':'請稍後按重讀資料。');
        return false;
      }finally{reload.disabled=false;loading=null;}
    })();
    return loading;
  }
  function run(){
    if(!data)return;
    const invalid=typed.map((field,i)=>field?.value?!syncTyped(i,true,true):false).findIndex(Boolean);
    if(invalid!==-1){
      out.replaceChildren(title('p','請先確認輸入的 ETF 代號。','study-alert'));
      typed[invalid].focus();
      return;
    }
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date());
    drawComparison(compareSelection(data,{base:selectors[0].value,slots:selectors.slice(1).map(s=>s.value),
      budget:budget.value.trim(),flags:[...form.querySelectorAll('input[name="etf-filter"]:checked')].map(e=>e.value)},today),data,out);
  }
  form.addEventListener('submit',e=>{e.preventDefault();run();});
  reload.addEventListener('click',async()=>{if(await load()&&selectors[0].value)run();});
  example.addEventListener('click',()=>{
    ['00929','00940','auto','auto'].forEach((code,i)=>{clearInput(i);selectors[i].value=code;});
    budget.value='600000';
    form.querySelectorAll('input[name="etf-filter"]').forEach(el=>el.checked=['monthly','stable','cash'].includes(el.value));
    run();
  });
  let started=false;
  const start=()=>{if(!started){started=true;void load();}};
  document.querySelectorAll('[data-page="stock"],#open-etf').forEach(e=>e.addEventListener('click',start));
  if(!el('stock')?.classList.contains('hide'))start();
}
if(typeof document!=='undefined')void attachCompare();
