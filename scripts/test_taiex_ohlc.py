from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import market_cycle as market
import update_taiex_ohlc as ohlc

DAY = "2026-12-14"
CLOSE = 37028.17
ROW = {"Date": "1151214", "OpeningIndex": "37321.96", "HighestIndex": "37811.58",
       "LowestIndex": "36908.37", "ClosingIndex": "37028.17"}


class DailyOpenDataTests(unittest.TestCase):
    def test_reconciles_official_close(self):
        self.assertEqual(ohlc.verified_rows([ROW], {DAY: CLOSE}, DAY)[DAY],
                         {"date": DAY, "open": 37321.96, "high": 37811.58, "low": 36908.37, "close": CLOSE})
        self.assertEqual(ohlc.verified_rows([ROW], {DAY: CLOSE + 1}, DAY), {})

    def test_rejects_future_dates_unconfirmed_days_and_inverted_range(self):
        self.assertEqual(ohlc.verified_rows([ROW], {DAY: CLOSE}, "2026-12-11"), {})
        self.assertEqual(ohlc.verified_rows([ROW], {}, DAY), {})
        with self.assertRaises(ValueError):
            ohlc.verified_rows([ROW | {"LowestIndex": "40000"}], {DAY: CLOSE}, DAY)

    def test_duplicate_date_rejected(self):
        with self.assertRaises(ValueError):
            ohlc.verified_rows([ROW, ROW], {DAY: CLOSE}, DAY)

    def test_refresh_retains_prior_day_and_skips_redundant_fetch(self):
        now = datetime.fromisoformat(DAY + "T14:05:00+08:00")
        prior_row = {"date": "2026-12-11", "open": 37758.85, "high": 37758.85, "low": 36743.82, "close": 36814.39}
        with TemporaryDirectory() as tmp, patch.object(market, "DATA", Path(tmp)), \
                patch.object(market, "is_session", return_value=True), patch.object(market, "fetch", return_value=[ROW]) as fetch:
            market.write("taiex.json", {"verified": True, "rows": [{"date": DAY, "close": CLOSE}]})
            market.write(ohlc.TARGET, {"rows": [prior_row]})
            self.assertEqual(ohlc.refresh(now)["status"], "updated")
            self.assertEqual(ohlc.refresh(now)["status"], "unchanged")
            self.assertEqual(market.read(ohlc.TARGET)["rows"][0], prior_row)
            self.assertEqual(fetch.call_count, 1)

    def test_no_fetch_or_publish_before_confirmed_close(self):
        now = datetime.fromisoformat(DAY + "T13:32:00+08:00")
        with TemporaryDirectory() as tmp, patch.object(market, "DATA", Path(tmp)), \
                patch.object(market, "is_session", return_value=True), patch.object(market, "fetch") as fetch:
            market.write("taiex.json", {"verified": True, "rows": [{"date": "2026-12-11", "close": 36814.39}]})
            self.assertEqual(ohlc.refresh(now)["status"], "unchanged")
            self.assertFalse((market.DATA / ohlc.TARGET).exists())
            fetch.assert_not_called()


if __name__ == "__main__":
    unittest.main()
