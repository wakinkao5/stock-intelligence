"""Attach separately verified official NAV and selected issuer-confirmed cycles."""
import argparse
import csv
import datetime as dt
import io
import json
import math
import urllib.request
from pathlib import Path

NAV_URL = 'https://www.sitca.org.tw/MemberK0000/F/03/nav.csv'
# Issuer statements; other labels require explicit text in the exchange release.
ISSUER = {
    '00878': ('quarterly','https://www.cathaysite.com.tw/ETF/detail/ECN'),
    '00919': ('quarterly','https://www.capitalfund.com.tw/etf/product/detail/195'),
    '00940': ('monthly','https://www.yuantafunds.com/myfund/information/1245?tab=3'),
}

def enrich(snap, raw):
    reader = csv.DictReader(io.StringIO(raw))
    needed = {'日期','受益憑證代號','幣別','基金淨值'}
    if not needed.issubset(reader.fieldnames or ()):
        raise ValueError('NAV 欄位不符')
    navs={}
    blocked=set()
    cut=dt.date.fromisoformat(snap['asOf'])
    for row in reader:
        code=row['受益憑證代號']
        if row['幣別']!='TWD' or not code: continue
        try:
            date=dt.datetime.strptime(row['日期'],'%Y%m%d').date()
            value=float(row['基金淨值'].replace(',',''))
        except (ValueError,AttributeError):
            continue
        if date>cut or (cut-date).days>7 or not math.isfinite(value) or value<=0:
            continue
        key=(code,date)
        if key in navs and navs[key]!=value: blocked.add(key)
        navs[key]=value
    for fund in snap['funds']:
        code=fund['code']
        verified=ISSUER.get(code)
        fund['cycle'],fund['cycleSource']=verified or (
            ('monthly','https://www.twse.com.tw/zh/ETFortune/dividendList')
            if fund.get('monthly') else ('unknown',None))
        fund['monthly']=fund['cycle']=='monthly'
        rows=[(date,value) for (k,date),value in navs.items() if k==code and (k,date) not in blocked]
        if rows:
            date,value=max(rows)
            fund.update(nav=value,navDate=date.isoformat())
        else:
            fund.update(nav=None,navDate=None)
    if not any(f['nav'] is not None for f in snap['funds']):
        raise ValueError('沒有可核實的新台幣 ETF 淨值，未覆蓋')
    snap['navSource']='https://data.gov.tw/dataset/11109'
    return snap

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--snapshot',type=Path,default=Path('data/etf-study.json'))
    p.add_argument('--nav-file',type=Path)
    args=p.parse_args()
    if args.nav_file:
        raw=args.nav_file.read_text(encoding='utf-8-sig')
    else:
        with urllib.request.urlopen(NAV_URL,timeout=20) as response:
            raw=response.read().decode('utf-8-sig')
    data=enrich(json.loads(args.snapshot.read_text()),raw)
    tmp=args.snapshot.with_suffix('.tmp')
    tmp.write_text(json.dumps(data,ensure_ascii=False,separators=(',',':'))+'\n')
    tmp.replace(args.snapshot)
    print(sum(f['nav'] is not None for f in data['funds']), '/',len(data['funds']), 'NAV attached')
