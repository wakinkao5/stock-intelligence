"""Validate an approved original bulletin excerpt and store its public envelope.

This is not a ChatGPT or Telegram scraper. Obtain the original through the
authorized archive connector, review public rights/privacy, then call this tool.
No new forecasts, quote acquisition, or network access occurs here.
"""
import argparse
import json
import re
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

TAIPEI = timezone(timedelta(hours=8))
SLOTS = ("08:40", "10:00", "13:00", "16:00")
LABELS = ("盤前", "早盤", "尾盤", "盤後")
KEYS = {"date", "slot", "published_at", "source", "headline", "excerpt", "source_note"}
PRIVATE = re.compile(
    r"https?://|chatgpt\.com|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|"
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|"
    r"\b(?:sk-|ghp_|github_pat_|bearer\b)|\b\d{8,12}:[A-Za-z0-9_-]{24,}|"
    r"[\x00-\x09\x0b-\x1f\x7f<>]|[\ue000-\uf8ff]",
    re.IGNORECASE,
)
HEADLINE = re.compile(r"^台股(盤前|早盤|尾盤|盤後|收盤)速報[｜|]\s*(\d{1,2})/(\d{1,2})(?:[（(][一二三四五六日][）)])?\s*(\d{2}:\d{2})$")
def validate(doc, expected_day, expected_slot, now=None):
    if not isinstance(doc, dict) or set(doc) != KEYS or doc["source"] != "ChatGPT 原始速報":
        raise ValueError("資料欄位或來源無法核對")
    if expected_slot not in SLOTS or doc["date"] != expected_day or doc["slot"] != expected_slot:
        raise ValueError("資料日期或時段不符")
    day = date.fromisoformat(expected_day)
    if day.isoformat() != expected_day or day.weekday() >= 5:
        raise ValueError("非有效的平日日期")
    stamp = doc["published_at"]
    if not isinstance(stamp, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+08:00", stamp):
        raise ValueError("缺實際發布時間")
    published = datetime.fromisoformat(stamp)
    slot_at = datetime.fromisoformat(f"{expected_day}T{expected_slot}:00+08:00")
    index = SLOTS.index(expected_slot)
    next_slot = (datetime.fromisoformat(f"{expected_day}T{SLOTS[index+1]}:00+08:00")
                 if index < len(SLOTS)-1 else datetime.combine(day+timedelta(days=1), datetime.min.time(), TAIPEI))
    now = now or datetime.now(TAIPEI)
    if published.date() != day or published > now or published < slot_at - timedelta(minutes=10) or published >= next_slot:
        raise ValueError("原稿發布時間不在所屬時段")
    for key, maximum in (("headline", 140), ("excerpt", 1600), ("source_note", 260)):
        value = doc[key]
        if not isinstance(value, str) or not value.strip() or len(value) > maximum or PRIVATE.search(value):
            raise ValueError(f"{key} 為空、過長或含不宜發布內容")
    m = HEADLINE.fullmatch(doc["headline"])
    kinds = (LABELS[index], "收盤") if index == 3 else (LABELS[index],)
    if not m or m[1] not in kinds or (int(m[2]),int(m[3]),m[4]) != (day.month,day.day,expected_slot):
        raise ValueError("原稿標題的日期或時段不符")
    return doc

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", required=True)
    ap.add_argument("--slot", choices=SLOTS, required=True)
    ap.add_argument("--root", type=Path, default=Path("."))
    ap.add_argument("--write", action="store_true")
    opts = ap.parse_args()
    try:
        doc = validate(json.load(sys.stdin), opts.date, opts.slot)
        path = opts.root / "data" / "chat-reports" / (opts.date + "-" + opts.slot.replace(":","") + ".json")
        if opts.write:
            path.parent.mkdir(parents=True, exist_ok=True)
            try:
                with path.open("x", encoding="utf-8") as handle:
                    json.dump(doc, handle, ensure_ascii=False, indent=2)
                    handle.write("\n")
            except FileExistsError:
                if json.loads(path.read_text(encoding="utf-8")) != doc:
                    raise ValueError("同日同時段已有不同原稿，不能覆寫")
            if json.loads(path.read_text(encoding="utf-8")) != doc:
                raise ValueError("回讀驗收失敗")
        else:
            json.dump(doc, sys.stdout, ensure_ascii=False, indent=2)
            sys.stdout.write("\n")
    except (TypeError, ValueError, OSError) as err:
        print(str(err), file=sys.stderr)
        raise SystemExit(2) from None

if __name__ == "__main__":
    main()
