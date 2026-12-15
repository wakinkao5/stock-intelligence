"""Accumulate officially licensed daily TAIEX OHLC, not restricted intraday data."""
import math
from datetime import datetime, time
from urllib.error import URLError

import market_cycle as market

SOURCE = "https://openapi.twse.com.tw/v1/indicesReport/MI_5MINS_HIST"
LICENSE = "https://data.gov.tw/dataset/11755"
TARGET = "taiex-ohlc.json"
FIELDS = {"open": "OpeningIndex", "high": "HighestIndex", "low": "LowestIndex", "close": "ClosingIndex"}


def verified_rows(response, closes, eligible):
    if not isinstance(response, list) or not response:
        raise ValueError("Empty TWSE daily OHLC data")
    result = {}
    seen = set()
    for raw in response:
        day = market.roc_date(raw["Date"])
        if day in seen:
            raise ValueError("Duplicate date in TWSE daily OHLC")
        seen.add(day)
        if day > eligible or day not in closes:
            continue
        values = {key: float(str(raw[field]).replace(",", "")) for key, field in FIELDS.items()}
        if not all(math.isfinite(value) and value > 0 for value in values.values()):
            raise ValueError("Invalid TWSE daily OHLC value")
        if not values["low"] <= min(values["open"], values["close"]) <= max(values["open"], values["close"]) <= values["high"]:
            raise ValueError("Invalid TWSE daily OHLC range")
        if values["close"] == closes[day]:
            result[day] = {"date": day, **values}
    return result


def refresh(now):
    try:
        now = now.astimezone(market.TZ)
        if now.time() >= time(13, 30) and market.is_session(now.date()):
            expected = now.date().isoformat()
        else:
            expected = market.adjacent_session(now.date(), -1).isoformat()
        book = market.read("taiex.json")
        if book["verified"] is not True:
            raise ValueError("Unverified official close history")
        closes = {row["date"]: row["close"] for row in book["rows"]}
        file = market.DATA / TARGET
        previous = market.read(TARGET) if file.exists() else {"rows": []}
        prior_rows = {row["date"]: row for row in previous["rows"]}
        if expected in prior_rows and prior_rows[expected]["close"] == closes.get(expected):
            return {"status": "unchanged", "quote_date": expected}
        if expected not in closes:
            return {"status": "unchanged", "detail": "等待當日證交所正式收盤核對"}
        verified = verified_rows(market.fetch(SOURCE), closes, expected)
        conflict = set(prior_rows) & set(verified)
        if any(prior_rows[day] != verified[day] for day in conflict):
            raise ValueError("New OHLC conflicts with archived official data")
        rows = sorted((prior_rows | verified).values(), key=lambda row: row["date"])
        if previous["rows"] != rows:
            market.write(TARGET, {"updated_at": datetime.now(market.TZ).isoformat(timespec="seconds"),
                                  "source": SOURCE, "license_dataset": LICENSE, "rows": rows})
        date = rows[-1]["date"] if rows else None
        if expected not in verified:
            return {"status": "unchanged", "quote_date": date, "detail": "盤後開高低收未發布或收盤不符"}
        return {"status": "updated", "quote_date": date}
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, URLError) as error:
        return {"status": "error", "detail": str(error)}


if __name__ == "__main__":
    import json
    result = refresh(datetime.now(market.TZ))
    print(json.dumps(result, ensure_ascii=False))
    raise SystemExit(result["status"] == "error")
