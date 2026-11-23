import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from probafoot import db, forecast, refresh
from test_forecast import ROWS, seed_matches, write_fixtures

NOW = datetime(2026, 11, 20, 12, 0)


class TestRefresh(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = db.connect(Path(self.tmp.name) / "r.sqlite")
        seed_matches(self.conn)
        self.fx = Path(self.tmp.name) / "fixtures.csv"
        write_fixtures(self.fx, ROWS[:2])

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def test_backtest_due_logic(self):
        self.assertTrue(refresh.backtest_due(self.conn, "E0", 24, now=NOW))            # aucun backtest
        self.conn.execute("INSERT INTO runs (run_id, league, seasons, created_at) VALUES ('a','E0','[]',?)", ((NOW - timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%S"),))
        self.conn.commit()
        self.assertFalse(refresh.backtest_due(self.conn, "E0", 24, now=NOW))           # récent
        self.assertTrue(refresh.backtest_due(self.conn, "E0", 2, now=NOW))             # seuil dépassé
        self.assertTrue(refresh.backtest_due(self.conn, "F1", 24, now=NOW))            # autre ligue

    def test_default_test_seasons_are_the_last_three_complete_ones(self):
        self.assertEqual(refresh.default_test_seasons(datetime(2026, 11, 20)), ["2324", "2425", "2526"])

    def test_offline_pass_runs_forecast_and_tracking(self):
        rep = refresh.run(self.conn, ["E0"], offline=True, fixtures_path=self.fx, backtest_hours=None, now=NOW)
        self.assertTrue(rep["ok"], rep["errors"])
        self.assertEqual(rep["steps"]["forecast"]["matches"], 2)
        self.assertEqual(rep["steps"]["tracking"]["n_pending"], 2)
        self.assertEqual(rep["steps"]["backtest"], [])

    def test_one_failing_step_does_not_block_the_others(self):
        with mock.patch("probafoot.ingest.ingest", side_effect=RuntimeError("source en panne")):
            rep = refresh.run(self.conn, ["E0"], offline=False, fixtures_path=self.fx, backtest_hours=None, now=NOW)
        self.assertFalse(rep["ok"])
        self.assertTrue(any("ingest" in e and "source en panne" in e for e in rep["errors"]))
        self.assertIsNone(rep["steps"]["ingest"])
        self.assertEqual(rep["steps"]["forecast"]["matches"], 2)     # les prévisions ont tourné quand même

    def test_pass_is_idempotent(self):
        refresh.run(self.conn, ["E0"], offline=True, fixtures_path=self.fx, backtest_hours=None, now=NOW)
        n = self.conn.execute("SELECT COUNT(*) FROM forecasts").fetchone()[0]
        rep = refresh.run(self.conn, ["E0"], offline=True, fixtures_path=self.fx, backtest_hours=None, now=NOW + timedelta(hours=6))
        self.assertEqual(rep["steps"]["forecast"]["new_forecasts"], 0)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM forecasts").fetchone()[0], n)


class TestCli(unittest.TestCase):
    def test_cli_commands_run_end_to_end(self):
        from probafoot.__main__ import main
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "c.sqlite")
            self.assertEqual(main(["--db", path, "ingest", "--leagues", "E0", "--offline", "--seasons", "1516"]), 0)
            self.assertEqual(main(["--db", path, "refresh", "--offline", "--no-backtest", "--leagues", "E0"]), 0)
            self.assertEqual(main(["--db", path, "tracking"]), 0)


if __name__ == "__main__":
    unittest.main()
