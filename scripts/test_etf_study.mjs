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
