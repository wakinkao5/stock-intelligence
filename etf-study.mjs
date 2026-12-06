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
