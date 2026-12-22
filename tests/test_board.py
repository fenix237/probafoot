"""Tableau des matchs : jour, résultats (avec pronostic) et prédictions."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from probafoot import db, forecast, service
from test_forecast import NOW, ROWS, seed_matches, write_fixtures


class TestBoard(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = db.connect(Path(self.tmp.name) / "b.sqlite")
        seed_matches(self.conn)
        fx = Path(self.tmp.name) / "fixtures.csv"
        write_fixtures(fx, ROWS)
        forecast.run(self.conn, ["E0"], fixtures_path=fx, now=NOW)

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def play(self, home, away, kickoff, hg, ag):
        cur = self.conn.execute("INSERT INTO matches (league, season, kickoff, home, away, hg, ag) VALUES ('E0','2627',?,?,?,?,?)",
                                (kickoff, home, away, hg, ag))
        self.conn.execute("INSERT INTO events (event_id, event_type, match_id, payload, occurred_at, known_at, source) VALUES (?,?,?,?,?,?,?)",
                          (f"x{cur.lastrowid}", "MATCH_RESULT", cur.lastrowid, json.dumps({}), kickoff, kickoff, "test"))
        self.conn.commit()

    def test_upcoming_days_carry_frozen_forecast_and_extras(self):
        b = service.board(self.conn, "2026-12-05", "2026-12-07", league="E0", now=NOW)
        self.assertEqual(b["summary"]["upcoming"], 4)
        ars = next(i for i in b["items"] if i["home"] == "Arsenal")
        self.assertEqual((ars["status"], ars["source"], ars["kind"]), ("upcoming", "frozen", "upcoming"))
        self.assertAlmostEqual(sum(ars["model"]), 1.0, places=6)
        self.assertEqual(len(ars["extras"]["top_scores"]), 3)
        self.assertIsNone(ars["hit"])
        mystery = next(i for i in b["items"] if i["home"] == "Mystery Town")
        self.assertEqual(mystery["flags"], ["equipe_sans_historique"])
        self.assertEqual(b["prev_day"], "2025-12-26")

    def test_played_match_replaces_forecast_and_is_judged(self):
        self.play("Arsenal", "Chelsea", "2026-12-05T15:00", 2, 0)
        b = service.board(self.conn, "2026-12-05", "2026-12-05", now=NOW)
        self.assertEqual(len(b["items"]), 1)                   # pas de doublon prévision + résultat
        m = b["items"][0]
        self.assertEqual((m["status"], m["source"], m["result"], m["score"]), ("played", "frozen", "H", [2, 0]))
        self.assertEqual(m["hit"], m["pick"] == 0)
        self.assertEqual(b["summary"]["judged"], 1)
        uid = self.conn.execute("SELECT id FROM upcoming WHERE home='Arsenal' AND away='Chelsea'").fetchone()[0]
        self.assertEqual(service.fixture(self.conn, "upcoming", uid)["kind"], "match")

    def test_old_match_without_stored_prediction_gets_retro_estimate(self):
        b = service.board(self.conn, "2025-12-20", "2025-12-20", now=NOW)
        m = b["items"][0]
        self.assertEqual((m["status"], m["source"]), ("played", "retro"))
        self.assertAlmostEqual(sum(m["model"]), 1.0, places=6)
        self.assertIn(m["hit"], (True, False))

    def test_upcoming_fixture_has_history_and_markets(self):
        uid = self.conn.execute("SELECT id FROM upcoming WHERE home='Wolves'").fetchone()[0]
        f = service.fixture(self.conn, "upcoming", uid, now=NOW)
        self.assertEqual(len(f["history"]), 1)
        self.assertIn("over_2.5", f["markets"])
        self.assertIn("B365", f["all_odds"]["pre"])
        with self.assertRaises(service.NotFound):
            service.fixture(self.conn, "match", 999999)


if __name__ == "__main__":
    unittest.main()
