"""Offline state-machine tests using synthetic Sep/Dec snapshots only."""
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from unittest.mock import patch

import market_cycle as cycle

FRI = "2026-12-04"
MON = "2026-12-07"
TUE = "2026-12-08"


def at(day, time):
    return datetime.fromisoformat(f"{day}T{time}+08:00")


def draft(move=100, base=FRI):
    return {"direction": "震盪", "flat_pct": .30, "base_date": base, "base_close": 10000,
            "estimated_close": 10000+move, "estimated_change_pct": move/100, "estimated_change": move,
            "estimated_range": {"low": 9700, "high": 10400}}


class ForecastLoopTests(TestCase):
    def setUp(self):
        directory=self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(cycle,"DATA",Path(directory)))
        cycle.write("twse-calendar.json",{"closed":{"2026":[]}})
        cycle.write("predictions.json",{"rows":[]})
        cycle.write("verification.json",{"rows":[],"stats":{}})
        self.clock=self.enterContext(patch.object(cycle,"datetime",wraps=datetime))
        self.enterContext(patch.object(cycle.subprocess,"check_output",return_value="source-commit"))

    def friday(self, move, value="13:40:14"):
        now=at(FRI,value)
        self.clock.now.return_value=now
        with patch.object(cycle,"forecast_inputs",return_value=draft(move)):
            cycle.save_initial(now)

    def capture(self, value, move):
        now=at(MON,value)
        self.clock.now.return_value=now
        with patch.object(cycle,"forecast_inputs",return_value=draft(move)):
            cycle.capture_forecast(now)

    def lock(self, value):
        now=at(MON,value)
        self.clock.now.return_value=now
        cycle.lock_forecast(now)

    def test_friday_initial_remains_when_later_inputs_change(self):
        self.friday(100)
        self.friday(-200,"16:12:00")
        b=cycle.audit_book(at(MON,"00:00:00").date())
        self.assertEqual(b["initial"]["direction"],"偏多")
        self.assertEqual(b["initial"]["captured_at"],at(FRI,"13:40:14").isoformat())
        self.assertEqual(b["morning"],[])

    def test_reconciliation_uses_latest_pre_cutoff_then_preserves_it(self):
        self.friday(100)
        self.capture("08:20:31",100)
        self.capture("08:44:57",-100)
        self.capture("08:45:00",300)
        self.lock("08:44:58")
        self.assertEqual(cycle.read("predictions.json")["rows"],[])
        self.lock("08:45:21")
        record=cycle.read("predictions.json")["rows"][0]
        self.assertEqual(record["direction"],"偏空")
        self.assertEqual(record["captured_at"],at(MON,"08:44:57").isoformat())
        self.assertEqual(record["cutoff_at"],at(MON,"08:45:00").isoformat())
        self.assertEqual(record["locked_at"],at(MON,"08:45:21").isoformat())
        self.lock("13:44:00")
        self.assertEqual(cycle.read("predictions.json")["rows"],[record])

    def test_only_friday_fallback_can_be_used_without_morning_capture(self):
        self.friday(-100)
        self.lock("08:45:33")
        record=cycle.read("predictions.json")["rows"][0]
        self.assertEqual(record["kind"],"previous_close")
        self.assertEqual(cycle.verify({"date":MON,"close":9999},{"date":FRI,"close":10000},record)["status"],"correct")

    def test_late_run_cannot_lock_even_if_archive_exists(self):
        self.friday(100)
        self.capture("08:43:12",-100)
        self.lock("08:46:00")
        self.lock("09:07:21")
        self.assertEqual(cycle.read("predictions.json")["rows"],[])

    def test_no_archive_no_forecast_no_fake_backfill(self):
        self.capture("08:46:00",100)
        self.lock("09:10:00")
        self.assertFalse(cycle.read("predictions.json")["rows"])
        close={"date":MON,"close":9990}
        result=cycle.verify(close,{"date":FRI,"close":10000},None)
        self.assertEqual(result["lock_status"],"missed")
        self.assertEqual(cycle.stats([result])["valid"],0)
        self.assertIsNone(cycle.stats([result])["overall"])

    def test_0840_bulletin_never_locks(self):
        with patch.object(cycle,"forecast_inputs",return_value=draft(1)):
            glance=cycle.publish_morning_slot(at(MON,"08:41:00"))
        self.assertEqual(glance["direction"],"偏多")
        self.assertFalse(cycle.read("predictions.json")["rows"])

    def test_binary_threshold_is_zero_and_flat_is_wrong(self):
        self.capture("08:43:00",1)
        self.lock("08:45:02")
        pred=cycle.read("predictions.json")["rows"][0]
        p={"date":FRI,"close":10000}
        for index,status in [(10000.01,"correct"),(10000,"incorrect"),(9999.99,"incorrect")]:
            scored=cycle.verify({"date":MON,"close":index},p,pred)
            self.assertEqual(scored["status"],status)
            self.assertEqual(scored["grading_rule"],"up-down-v1")
        wrong=cycle.verify({"date":MON,"close":10000.01},{"date":"2026-12-03","close":10000},pred)
        self.assertEqual(wrong["status"],"late")

    def test_reject_post_cutoff_or_cross_day_snapshot(self):
        day=at(MON,"08:45:00").date()
        for stamp in (at(MON,"08:45:00"),at(TUE,"08:12:00"),at(MON,"01:00:00")):
            b=cycle.audit_book(day)
            b["morning"]=[{**draft(100),"date":MON,"kind":"morning","captured_at":stamp.isoformat()}]
            cycle.save_audit(day,b)
            self.lock("09:45:00")
            self.assertFalse(cycle.read("predictions.json")["rows"])

    def test_after_0845_no_provisional_recalculation(self):
        cycle.write("outlook.json",{"date":MON,"status":"provisional","estimated_close":10004})
        with patch.object(cycle,"forecast_inputs") as calculate:
            cycle.publish_outlook(at(MON,"08:45:00"))
            cycle.publish_outlook(at(MON,"10:00:00"))
        calculate.assert_not_called()

    def test_official_close_grades_saved_formal_forecast_once(self):
        self.capture("08:43:12",-100)
        self.lock("08:45:16")
        cycle.write("taiex.json",{"verified":True,"rows":[{"date":FRI,"close":10000,"trade_value":100}]})
        now=at(MON,"13:35:22")
        self.clock.now.return_value=now
        with patch.object(cycle,"daily_close",return_value={"date":MON,"close":9970,"trade_value":120}), patch.object(cycle,"forecast_inputs",return_value=draft(10,MON)):
            cycle.publish_close(now)
            cycle.publish_close(now)
        results=cycle.read("verification.json")
        self.assertEqual(len(results["rows"]),1)
        self.assertEqual(results["rows"][0]["status"],"correct")
        self.assertEqual(results["stats"]["overall"],1.0)
        self.assertEqual(cycle.audit_book(at(TUE,"00:00:00").date())["initial"]["kind"],"previous_close")

    def test_close_waits_for_official_after_1330(self):
        cycle.write("taiex.json",{"verified":True,"rows":[{"date":FRI,"close":10000}]})
        with patch.object(cycle,"daily_close",side_effect=ValueError),patch.object(cycle,"fetch_month",return_value=[]):
            cycle.publish_close(at(MON,"13:30:00"))
            self.assertEqual(cycle.read("verification.json")["rows"],[])

if __name__=="__main__":
    main()
