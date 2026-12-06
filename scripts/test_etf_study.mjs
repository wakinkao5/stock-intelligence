import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {intent,recommend} from '../etf-study.mjs';
const data=JSON.parse(readFileSync(new URL('../data/etf-study.json',import.meta.url)));
const date=data.asOf;
const example='我持有 00929，想找台股月配 ETF，配息穩一點，預算60萬';
test('natural language returns original plus up to three different candidates',()=>{
 const r=recommend(data,example,date);
 assert.equal(r.p.budget,600000);
 assert.deepEqual(r.base.map(f=>f.code),['00929']);
 assert.equal(r.options.length,3);
 assert.ok(r.options.every(f=>f.monthly&&f.code!=='00929'));
 assert.ok(r.options[0].swing<=r.options[1].swing);
 assert.ok(r.commonQuote);
});
test('cash amount priority uses the same close date',()=>{
 const r=recommend(data,'台股月配 ETF，現金流優先，預算50萬',date);
 assert.ok(r.options[0].estimateRatio>=r.options[1].estimateRatio);
 assert.equal(new Set(r.options.map(f=>f.closeDate)).size,1);
});
test('not eligible and unsupported dimensions are not guessed',()=>{
 assert.match(recommend(data,'台股月配、我要跌幅小',date).error,/跌幅/);
 assert.match(recommend(data,'不要月配',date).error,/排除/);
 assert.match(recommend(data,'月配 ETF，配息穩，現金流優先',date).error,/優先哪一個/);
 assert.match(recommend(data,'美股ETF',date).error,/美股/);
});
test('input without supported preference or valid amount requests clarification',()=>{
 assert.match(recommend(data,'你好',date).error,/先不|想優先/);
 assert.match(recommend(data,'月配 ETF，預算六十萬',date).error,/金額格式/);
 assert.equal(intent('月配 ETF，預算60.5萬').budget,605000);
});
test('fail closed for expired and invalid data',()=>{
 assert.match(recommend(data,example,'2030-01-01').error,/過期/);
 assert.match(recommend(data,example,'2025-01-01').error,/日期/);
 assert.match(recommend({},example,date).error,/資料不足/);
});
test('fair monetary comparison suppressed if same date not verified',()=>{
 const altered=structuredClone(data);
 altered.funds.forEach(f=>{f.close=null;f.closeDate=null;});
 assert.match(recommend(altered,'台股月配 ETF，現金流優先',date).error,/收盤價/);
 assert.equal(recommend(altered,example,date).options.length,3);
});
test('missing original holding is explicitly surfaced',()=>{
 assert.deepEqual(recommend(data,'持有 09999，想找月配',date).missing,['09999']);
});
import {compareSelection} from '../etf-study.mjs';
test('mix manual and automatic slots with two priorities selected',()=>{
 const r=compareSelection(data,{base:'00929',slots:['00940','auto','auto'],flags:['monthly','stable','cash'],budget:600000},date);
 assert.equal(r.columns.length,4);
 assert.deepEqual(r.columns.slice(0,2).map(c=>c.kind),['基準','自選']);
 assert.equal(new Set(r.columns.map(c=>c.fund.code)).size,4);
 assert.deepEqual(r.weights,['stable','cash']);
 assert.ok(r.sameQuote);
 assert.ok(r.columns.every(c=>c.fund.nav>0));
 assert.ok(r.columns.slice(2).every(c=>c.fund.monthly&&c.reason.includes('現金起伏')));
});
test('some fields constrain recommendations only; multiple cycles are alternatives',()=>{
 let r=compareSelection(data,{base:'00929',slots:['00878','auto','auto'],flags:['monthly'],budget:''},date);
 assert.equal(r.columns[1].fund.cycle,'quarterly');
 assert.ok(r.columns.slice(2).every(c=>c.fund.monthly));
 r=compareSelection(data,{base:'00929',slots:['auto','auto','auto'],flags:['monthly','quarterly']},date);
 assert.ok(r.columns.slice(1).every(c=>['monthly','quarterly'].includes(c.fund.cycle)));
});
test('requires unique picks and preserves old snapshot as manual history',()=>{
 assert.match(compareSelection(data,{base:'00929',slots:['00929']},date).error,/同一檔/);
 const r=compareSelection(data,{base:'00929',slots:['00940','auto']},'2030-01-01');
 assert.equal(r.columns.length,2);
 assert.match(r.cause,/暫停自動推薦/);
});
test('missing common quote prevents like-for-like cash ranking',()=>{
 const input=structuredClone(data);
 input.funds.find(x=>x.code==='00940').closeDate='2026-12-03';
 const r=compareSelection(input,{base:'00929',slots:['00940','auto'],flags:['cash'],budget:600000},date);
 assert.equal(r.columns.length,2);
 assert.equal(r.sameQuote,false);
 assert.match(r.cause,/不足/);
});
import {resolveTypedEtf} from '../etf-study.mjs';
test('typed ETF codes retain leading zeros and accept full-width paste',()=>{
 const codes=new Set(['00929','00878','00403A']);
 assert.deepEqual(resolveTypedEtf(' ００９２９ ',codes),{key:'00929',state:'matched'});
 assert.deepEqual(resolveTypedEtf('00403a',codes),{key:'00403A',state:'matched'});
 assert.equal(resolveTypedEtf('929',codes).state,'unknown');
 assert.equal(resolveTypedEtf('09999',codes).state,'unknown');
 assert.equal(resolveTypedEtf('',codes).state,'empty');
});
