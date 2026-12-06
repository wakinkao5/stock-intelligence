"""Build a dated ETF comparison snapshot from Taiwan Stock Exchange public data.
Use saved source files for reproduction; network fetching is opt-in. Never publishes.
"""
import argparse, datetime as dt, json, math, re, urllib.request
from pathlib import Path

CATALOG = 'https://openapi.twse.com.tw/v1/opendata/t187ap47_L'
DIVIDENDS = 'https://www.twse.com.tw/rwd/zh/ETF/etfDiv'
CLOSE = 'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL'
TZ = dt.timezone(dt.timedelta(hours=8))

def roc(value):
    m = re.fullmatch(r'(\d{2,3})(?:年|/)?(\d{2})(?:月|/)?(\d{2})日?', str(value))
    if not m:
        return None
    y, mo, d = map(int, m.groups())
    return dt.date(1911+y, mo, d)

def valid_amount(value):
    try:
        n = float(str(value).replace(',', ''))
        return n if math.isfinite(n) and n > 0 else None
    except (ValueError, TypeError):
        return None

def read(folder, key, url):
    if folder:
        return json.loads((folder / f'{key}.json').read_text())
    with urllib.request.urlopen(url, timeout=25) as result:
        return json.load(result)

def build(profile, div, prices, as_of):
    fields = div.get('fields', [])
    if (not isinstance(profile,list) or len(profile)<100 or div.get('status')!='ok'
        or fields[:5] != ['證券代號','證券簡稱','除息交易日','收益分配基準日','收益分配發放日']
        or len(fields)<6 or '分配金額' not in fields[5] or len(div.get('data',[]))<100):
        raise ValueError('證交所資料不足或欄位異動')
    price_index = {p.get('Code'): p for p in prices} if isinstance(prices,list) else {}
    # Only use complete calendar months covered by the official annual file.
    period_end = as_of.replace(day=1)-dt.timedelta(days=1)
    months = range(2, period_end.month+1)
    if period_end.year != as_of.year or not months:
        raise ValueError('本年度還沒有完整月份；不得沿用未驗證年度')
    start = as_of.replace(month=2, day=1)
    events = {}
    monthly = set()
    for row in div['data']:
        if len(row)<6: raise ValueError('配息列缺欄位')
        code, _, ex, _, paid, amount = row[:6]
        rule = str(row[6] or "") if len(row)>6 else ""
        if re.search(r"按每月收益評價日|應按月依|每月分配之金額或不分配|每月進行收益分配", rule):
            monthly.add(code)
        ex, paid, amount = roc(ex), roc(paid), valid_amount(amount)
        if paid and ex and amount:
            key = (ex,paid)
            previous = events.setdefault(code,{}).get(key,amount)
            if previous!=amount: raise ValueError('同一筆配息金額不一致')
            events[code][key]=amount
    funds=[]
    for row in profile:
        code=row.get('基金代號','')
        listing=roc(row.get('上市日期',''))
        snapshot=roc(row.get('出表日期',''))
        if (not re.fullmatch(r'\d{4,6}A?',code) or row.get('是否包含國外成分股')!='否'
            or not re.search(r'股票型基金|\(股票\)',row.get('基金類型',''))
            or not snapshot or snapshot>as_of or (as_of-snapshot).days>10
            or not listing or listing>start):
            continue
        declared=events.get(code,{})
        hist=[dict(ex=ex.isoformat(),paid=paid.isoformat(),amount=value) for (ex,paid),value in sorted(declared.items()) if start<=paid<=period_end]
        if not hist: continue
        per_month = {}
        for event in hist:
            month = event['paid'][:7]
            per_month[month] = per_month.get(month, 0) + event['amount']
        amount = sum(per_month.values())
        mean = amount/len(months)
        swing = math.sqrt((sum((x-mean)**2 for x in per_month.values())+(len(months)-len(per_month))*mean**2)/len(months))/mean
        price=price_index.get(code,{})
        stamp=str(price.get('Date',''))
        close_date=roc(stamp) if len(stamp)<=7 else None
        close=valid_amount(price.get('ClosingPrice')) if close_date and close_date<=as_of and (as_of-close_date).days<=10 else None
        index=row.get('標的指數/追蹤指數名稱','')
        funds.append(dict(code=code,name=row['基金簡稱'],index=index, profileDate=snapshot.isoformat(),
                          monthly=code in monthly, incomeFocus=bool(re.search(r'高股息|優息|高息|入息|高殖利率|高填息|股利',index+' '+row['基金簡稱'])),
                          close=close,closeDate=close_date.isoformat() if close else None,
                          paidMonths=len(per_month), times=len(hist), amount=round(amount,8), swing=round(swing,8)))
    if len(funds)<10: raise ValueError('合資格 ETF 數量異常，保留舊版')
    return dict(version=2, asOf=as_of.isoformat(),start=start.isoformat(),end=period_end.isoformat(),
                months=len(months), funds=sorted(funds,key=lambda f:f['code']))

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('--source-dir', type=Path)
    ap.add_argument('--as-of', type=dt.date.fromisoformat, default=dt.datetime.now(TZ).date())
    ap.add_argument('--out',type=Path,default=Path('data/etf-study.json'))
    args=ap.parse_args()
    profile=read(args.source_dir,'catalog',CATALOG)
    div=read(args.source_dir,'div',DIVIDENDS)
    try: prices=read(args.source_dir,'close',CLOSE)
    except (OSError,ValueError): prices=[]
    out=build(profile,div,prices,args.as_of)
    if args.out.exists():
        old=json.loads(args.out.read_text())
        if old['asOf']>out['asOf']: raise ValueError('較舊的資料不得覆蓋新資料')
    tmp=args.out.with_suffix('.tmp')
    tmp.write_text(json.dumps(out,ensure_ascii=False,separators=(',',':'))+'\n')
    tmp.replace(args.out)
    print(out['asOf'],out['start'],out['end'],len(out['funds']),sum(f['close'] is not None for f in out['funds']))
