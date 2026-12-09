"""Regression checks for delayed publication and notification gates."""
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

import market_cycle as market
import stock_notifications as notifications
from update_intraday import delayed_series, refresh, save_intraday


class LockReceiptTests(TestCase):
    def test_notice_does_not_claim_a_late_lock_and_is_deduplicated(self):
        now = datetime.fromisoformat("2026-12-09T08:53:00+08:00")
        started = datetime.fromisoformat("2026-12-09T08:51:00+08:00")
        record = {"date":"2026-12-09", "status":"locked", "direction":"偏空",
                  "cutoff_at":"2026-12-09T08:45:00+08:00", "captured_at":"2026-12-09T08:42:00+08:00",
                  "locked_at":"2026-12-09T08:46:00+08:00"}
        with patch.dict("os.environ",{"TELEGRAM_CHAT_ID":"999","TELEGRAM_BOT_TOKEN":"mock"},clear=True), \
             patch.object(market,"is_session",return_value=True), patch.object(market,"eligible_candidate",return_value=True), \
             patch.object(market,"read",return_value={"rows":[record]}), patch.object(notifications,"reserve",side_effect=[True,False,True]), \
             patch.object(notifications,"telegram_send") as send, patch.object(notifications,"verify_pages",return_value=True):
            notifications.notify_lock(now,started)
            notifications.notify_lock(now,started)
            self.assertEqual(send.call_count,1)
            self.assertIn("未鎖定",send.call_args.args[0])
            record["locked_at"]="2026-12-09T08:45:12+08:00"
            notifications.notify_lock(now,started)
            self.assertIn("網站已鎖定",send.call_args.args[0])


class PublicationTests(TestCase):
    def test_candles_require_correct_day_and_completed_delay(self):
        payload = {"symbol": "IX0001", "date": "2026-11-26", "data": [
            {"date": "2026-11-26T09:39:00+08:00", "close": 100},
            {"date": "2026-11-26T09:40:00+08:00", "close": 101},
        ]}
        cutoff = datetime.fromisoformat("2026-11-26T09:40:00+08:00")
        self.assertEqual(delayed_series(payload, "IX0001", "2026-11-26", cutoff), [(cutoff, 100)])
        with self.assertRaises(ValueError):
            delayed_series(payload, "IX0043", "2026-11-26", cutoff)

    def test_provider_never_requested_with_unapproved_license(self):
        with patch.dict("os.environ", {"FUGLE_API_KEY": "test"}, clear=True), patch("urllib.request.urlopen") as request:
            with self.assertRaisesRegex(ValueError, "公開展示授權"):
                refresh(None, None, None)
            request.assert_not_called()

    def test_partial_refresh_preserves_verified_chart_and_other_market_quote(self):
        existing = {"date": "2026-11-26", "chart_complete": True,
                    "points": [{"at": "2026-11-26T13:30:00+08:00", "value": 100}],
                    "quotes": [{"symbol": "TAIEX", "quote_at": "2026-11-26T13:31:00+08:00", "value": 100}]}
        partial = {"date": "2026-11-26", "points": [],
                   "quotes": [{"symbol": "TPEX", "quote_at": "2026-11-26T13:31:00+08:00", "value": 99}]}
        with TemporaryDirectory() as directory, patch.object(market, "DATA", Path(directory)):
            market.write("intraday.json", existing)
            save_intraday(partial)
            stored = market.read("intraday.json")
            self.assertEqual(stored["points"], existing["points"])
            self.assertTrue(stored["chart_complete"])
            self.assertEqual({row["symbol"] for row in stored["quotes"]}, {"TAIEX", "TPEX"})

    def test_shared_report_and_alert_are_independent_of_telegram_credentials(self):
        report = {"date": "2026-11-26", "slot": "10:00", "executed_at": "2026-11-26T10:02:00+08:00",
                  "kind": "盤中延遲", "international": [], "forecast": {"status": "未鎖定", "direction": None,
                  "estimated_close": None}, "verification": "等待正式收盤", "quotes": [
                      {"symbol": "TAIEX", "value": 100, "change_pct": 1, "quote_at": "2026-11-26T09:39:00+08:00",
                       "source": "測試"},
                      {"symbol": "TPEX", "value": 99, "change_pct": -1, "quote_at": "2026-11-26T09:39:00+08:00",
                       "source": "測試"},
                  ]}
        with TemporaryDirectory() as directory, patch.object(market, "DATA", Path(directory)):
            status = {"state": "success", "slot": "10:00", "checked_at": report["executed_at"],
                      "report": "report.json", "last_success_at": None}
            market.write("report.json", report)
            with patch.dict("os.environ", {"TELEGRAM_CHAT_ID":"999", "TELEGRAM_BOT_TOKEN":"test"}, clear=True):
                with patch.object(notifications,"verify_pages",return_value=True) as verify, \
                     patch.object(notifications,"reserve",side_effect=[True,False,True]), \
                     patch.object(notifications,"telegram_send") as send:
                    notifications.deliver(status)
                    notifications.deliver(status)
                    verify.assert_called_with("report.json", report)
                    text = send.call_args.args[0]
                    self.assertIn("🔴 加權指數", text)
                    self.assertIn("🟢 上櫃指數", text)
                    self.assertEqual(send.call_count, 1)
                    verify.return_value = False
                    with self.assertRaisesRegex(ValueError,"同步未通過"):
                        notifications.deliver(status)
                    self.assertIn("正式網站未同步", send.call_args.args[0])
                    self.assertNotIn("加權指數 100", send.call_args.args[0])


class ScheduledReliabilityTests(TestCase):
    @staticmethod
    def at(stamp):
        return datetime.fromisoformat(stamp + "+08:00")

    def test_delayed_close_does_not_backdate_or_fail(self):
        now = self.at("2026-12-05T00:40:17")
        self.assertEqual(notifications.scheduled_slot("0 8 * * 1-5", now, now),
                         ("16:00", False, "已超過原時段，未補造速報"))
        now = self.at("2026-12-04T16:42:00")
        self.assertEqual(notifications.scheduled_slot("20 8 * * 1-5", now, now),
                         ("16:00", True, None))

    def test_late_background_is_eligible_only_for_current_same_day_window(self):
        now = self.at("2026-12-07T16:19:25")
        old = self.at("2026-12-06T08:17:00")
        self.assertEqual(notifications.select_run_slot("17 0 * * 1-5", now, now, "schedule"),
                         ("16:00", True, None))
        self.assertEqual(notifications.select_run_slot("17 0 * * 1-5", old, now, "schedule"),
                         (None, False, None))
        self.assertEqual(notifications.select_run_slot("40 0 * * 1-5", now, now, "schedule"),
                         ("16:00", True, None))
        self.assertEqual(notifications.select_run_slot("17 0 * * 1-5", now, now, "push"),
                         (None, False, None))
        self.assertEqual(notifications.select_run_slot("", now, now, "workflow_dispatch", "13:00")[2],
                         "已超過原時段，未補造速報")

    def test_unverified_intraday_is_labeled_and_has_no_market_inference(self):
        day, prior = "2026-12-07", "2026-12-04"
        now = self.at(day + "T10:22:05")
        with TemporaryDirectory() as directory, patch.object(market, "DATA", Path(directory)), \
             patch.object(market, "is_session", return_value=True), \
             patch.object(market, "previous_us_session", return_value="2026-12-04"), \
             patch.object(market, "adjacent_session", return_value=self.at(prior + "T00:00:00").date()), \
             patch.object(notifications.update_intraday,"refresh",side_effect=ValueError("not authorized")):
            market.write("taiex.json", {"verified":True,"rows":[{"date":"2026-12-03","close":101},{"date":prior,"close":99}]})
            market.write("global.json", {"rows":[{"symbol":name,"date":prior,"session_complete":True,"close":99,
                                                "change_pct":-1,"source":"fixture"} for name in ("TPEX","2330")]})
            for file in ("predictions.json","verification.json"):
                market.write(file, {"rows":[]})
            fast = notifications.prepare(now, "10:00", {})
            self.assertEqual(fast["state"], "failed")
            result = notifications.prepare(now, "10:00", {}, retry=True)
            report = market.read(result["report"])
            self.assertIn("盤中資料未能核實", report["kind"])
            self.assertIsNone(report["observation"])
            self.assertTrue(all(x["quote_at"].startswith(prior) for x in report["quotes"]))

    def test_retry_does_not_replace_or_recompute_valid_snapshot(self):
        with TemporaryDirectory() as directory, patch.object(market, "DATA", Path(directory)), \
             patch.object(market, "is_session", return_value=True), \
             patch.object(notifications.update_intraday, "refresh") as source:
            original = {"date": "2026-12-04", "executed_at": "2026-12-04T10:02:00+08:00"}
            path = notifications.snapshot_path("2026-12-04", "10:00")
            path.parent.mkdir()
            market.write("official-reports/2026-12-04-1000.json", original)
            status = notifications.prepare(self.at("2026-12-04T10:14:00"), "10:00", {}, retry=True)
            self.assertEqual(status["state"], "success")
            self.assertEqual(market.read(status["report"]), original)
            source.assert_not_called()

    def test_retry_keeps_original_quote_cutoff(self):
        with TemporaryDirectory() as directory, patch.object(market, "DATA", Path(directory)), \
             patch.object(market, "is_session", return_value=True), \
             patch.object(notifications.update_intraday, "refresh", side_effect=ValueError("not ready")) as source:
            market.write("taiex.json", {"rows": [{"date": "2026-12-03", "close": 100}]})
            market.write("global.json", {"rows": []})
            status = notifications.prepare(self.at("2026-12-04T10:14:00"), "10:00", {}, retry=True)
            self.assertEqual(source.call_args.args[0], self.at("2026-12-04T10:00:00"))
            self.assertTrue(status["alert"])
            self.assertEqual(status["state"], "failed")

    def test_missing_chart_does_not_block_valid_official_close(self):
        now = self.at("2026-12-04T16:05:00")
        with TemporaryDirectory() as directory, patch.object(market, "DATA", Path(directory)), \
             patch.object(market, "is_session", return_value=True), \
             patch.object(market, "previous_us_session", return_value="2026-12-03"), \
             patch.object(notifications.update_intraday, "refresh_final_chart", return_value=None):
            market.write("taiex.json", {"verified": True, "rows": [
                {"date": "2026-12-03", "close": 100}, {"date": "2026-12-04", "close": 98}]})
            market.write("global.json", {"rows": [
                {"symbol": sym, "date":"2026-12-04", "session_complete":True, "close":99,
                 "change_pct":-1, "source":"測試"} for sym in ("TPEX","2330")]})
            market.write("predictions.json", {"rows":[]})
            market.write("verification.json", {"rows":[{"date":"2026-12-04","status":"unlocked"}]})
            result=notifications.prepare(now, "16:00", {"markets":{"NVDA":{"status":"error"}}})
            self.assertEqual(result["state"], "success")
            self.assertEqual(result["intraday_chart"], "unavailable")
            self.assertEqual(result["source_issues"], {"NVDA":"error"})
            self.assertEqual(market.read(result["report"])["verification"], "未鎖定，排除統計")

    def test_alert_sent_only_once_on_retry_and_not_on_initial_pages_lag(self):
        status={"state":"failed","slot":"10:00","checked_at":"2026-12-04T10:02:00+08:00",
                "reason":"主要行情缺漏","alert":False}
        with patch.dict("os.environ", {"TELEGRAM_CHAT_ID":"999","TELEGRAM_BOT_TOKEN":"test"},clear=True), \
             patch.object(notifications,"reserve",side_effect=[True,False]) as reserve, \
             patch.object(notifications,"telegram_send") as send, \
             patch.object(notifications,"verify_pages",return_value=False), \
             patch.object(market,"read",return_value={}):
            notifications.deliver(status)
            notifications.deliver(dict(status,reason=None,state="success",report="mock.json"))
            send.assert_not_called()
            notifications.deliver(dict(status,alert=True))
            notifications.deliver(dict(status,alert=True,reason="網站仍未同步"))
            self.assertEqual(send.call_count,1)
            self.assertEqual(reserve.call_args_list[0],reserve.call_args_list[1])

    def test_full_trading_day_uses_locked_forecast_and_only_verified_quotes(self):
        day="2026-12-04"
        yesterday="2026-12-03"
        previous={"date":yesterday,"close":100}
        closed={"date":day,"close":98}
        def daily_latest(date):
            market.write("global.json", {"rows": [
                {"symbol":s,"date":date,"session_complete":True,"close":99,"change_pct":-1,"source":"測試"}
                for s in ("TPEX","2330")]})
        def sample_intraday(at,*_args):
            return {"date":day,"source":"測試","delay_minutes":20,"points":[],"quotes":[
                {"symbol":"TAIEX","quote_at":(at - notifications.timedelta(minutes=20)).isoformat(),
                 "value":99,"change_pct":-1}]}
        provisional={"date":day,"direction":"偏空","estimated_close":99}
        locked={**provisional,"on_time":True,"flat_pct":0.3}
        with TemporaryDirectory() as directory, patch.object(market, "DATA", Path(directory)), \
             patch.object(market, "is_session", return_value=True), \
             patch.object(market, "adjacent_session", return_value=self.at(yesterday+"T09:00:00").date()), \
             patch.object(market, "previous_us_session", return_value=yesterday), \
             patch.object(market, "latest_archived_candidate", return_value=provisional), \
             patch.object(notifications.update_intraday, "refresh",side_effect=sample_intraday), \
             patch.object(notifications.update_intraday, "refresh_final_chart",return_value=None):
            market.write("taiex.json", {"verified":True,"rows":[{"date":"2026-12-02","close":101},previous]})
            daily_latest(yesterday)
            market.write("predictions.json", {"rows":[]})
            market.write("verification.json", {"rows":[]})
            def verify_slot(slot):
                status=notifications.prepare(self.at(day+"T"+slot+":05"),slot,{})
                self.assertEqual(status["state"],"success",status)
                return market.read(status["report"])
            self.assertEqual(verify_slot("08:40")["forecast"]["status"],"盤前暫定")
            market.write("predictions.json", {"rows":[locked]})
            for slot in ("10:00","13:00"):
                r=verify_slot(slot)
                self.assertEqual(r["forecast"]["status"],"已鎖定")
                self.assertIn("盤前原判 偏空",r["observation"])
            daily_latest(day)
            market.write("taiex.json", {"verified":True,"rows":[previous,closed]})
            market.write("verification.json", {"rows":[{"date":day,"status":"correct"}]})
            r=verify_slot("16:00")
            self.assertEqual(r["quotes"][0]["value"],98)
            self.assertEqual(r["verification"],"方向正確")
            self.assertEqual(market.read("predictions.json")["rows"],[locked])
