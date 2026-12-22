import sys
import tempfile
import unittest
import json
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from probafoot import db, forecast, ingest, service

TEAMS = ["Arsenal", "Chelsea", "Wolves", "Brighton"]


def seed_matches(conn, n=360):
    """Historique synthétique réaliste pour le moteur : un match par jour, résultat + événement de résultat horodaté."""
    day0 = datetime(2025, 1, 1, 15, 0)
    for i in range(n):
        h, a = TEAMS[i % 4], TEAMS[(i + 1 + (i // 4) % 3) % 4]
        if h == a:
            a = TEAMS[(i + 2) % 4]
        ko = day0 + timedelta(days=i)
        cur = conn.execute("INSERT OR IGNORE INTO matches (league, season, kickoff, home, away, hg, ag) VALUES ('E0','2526',?,?,?,?,?)",
                           (ko.strftime("%Y-%m-%dT%H:%M"), h, a, (i * 7) % 4, (i * 3) % 3))
        if cur.rowcount:
            known = (ko + timedelta(hours=2, minutes=10)).strftime("%Y-%m-%dT%H:%M")
            conn.execute("INSERT INTO events (event_id, event_type, match_id, payload, occurred_at, known_at, source) VALUES (?,?,?,?,?,?,?)",
                         (f"r{cur.lastrowid}", "MATCH_RESULT", cur.lastrowid, json.dumps({}), ko.strftime("%Y-%m-%dT%H:%M"), known, "test"))
    conn.commit()

NOW = datetime(2026, 11, 20, 12, 0)
HEAD = "Div,Date,Time,HomeTeam,AwayTeam,Referee,B365H,B365D,B365A,AvgH,AvgD,AvgA,MaxH,MaxD,MaxA"


def write_fixtures(path, rows):
    path.write_text("\n".join([HEAD] + rows) + "\n", encoding="utf-8")


ROWS = [
    "E0,05/12/2026,15:00,Arsenal,Chelsea,X,1.80,3.80,4.60,1.78,3.75,4.50,1.85,3.90,4.80",
    "E0,06/12/2026,14:00,Wolves,Brighton,X,3.40,3.50,2.15,3.30,3.45,2.12,3.50,3.60,2.20",
    "E0,06/12/2026,16:30,Mystery Town,Arsenal,X,8.00,5.50,1.30,7.50,5.40,1.31,8.50,5.60,1.33",
    "E0,20/11/2026,12:30,Arsenal,Wolves,X,1.50,4.00,6.00,1.50,4.00,6.00,1.52,4.1,6.2",   # coup d'envoi dans 30 min : trop tard
    "E0,07/12/2026,15:00,Chelsea,Brighton,X,,,,,,,,,",                                       # sans cotes
    "D1,05/12/2026,15:00,Bayern,Dortmund,X,1.5,4,6,1.5,4,6,1.5,4,6",                         # autre ligue : ignorée
]


class TestForecast(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = db.connect(Path(self.tmp.name) / "f.sqlite")
        seed_matches(self.conn)
        self.fx = Path(self.tmp.name) / "fixtures.csv"
        write_fixtures(self.fx, ROWS)

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def count(self, table="forecasts", where=""):
        return self.conn.execute(f"SELECT COUNT(*) FROM {table} {where}").fetchone()[0]

    def test_parse_keeps_league_normalises_names_and_odds(self):
        fx = forecast.parse_fixtures(self.fx, ["E0"])
        self.assertEqual(len(fx), 5)
        self.assertEqual(fx[0]["odds"]["AVG"], (1.78, 3.75, 4.50))
        self.assertEqual(fx[4]["odds"], {})

    def test_store_upcoming_is_idempotent_and_records_odds_changes(self):
        fx = forecast.parse_fixtures(self.fx, ["E0"])
        forecast.store_upcoming(self.conn, fx, "2026-11-20T10:00:00")
        forecast.store_upcoming(self.conn, fx, "2026-11-20T16:00:00")
        self.assertEqual(self.count("upcoming"), 5)
        n1 = self.count("upcoming_odds")
        fx[0]["odds"]["B365"] = (1.70, 3.80, 4.60)
        forecast.store_upcoming(self.conn, fx, "2026-11-21T10:00:00")
        self.assertEqual(self.count("upcoming_odds"), n1 + 1)

    def test_forecasts_three_models_skip_late_and_oddsless_matches_stay_modelled(self):
        out = forecast.run(self.conn, ["E0"], fixtures_path=self.fx, now=NOW)
        self.assertEqual(out["imported"], 5)
        self.assertEqual(out["matches"], 4)           # le match à 12h30 est écarté (< 1 h)
        rows = self.conn.execute("SELECT * FROM forecasts WHERE upcoming_id = (SELECT id FROM upcoming WHERE home='Arsenal' AND away='Chelsea')").fetchall()
        self.assertEqual({r["model"] for r in rows}, {"dc", "elo", "market_pre"})
        for r in rows:
            self.assertAlmostEqual(r["p_h"] + r["p_d"] + r["p_a"], 1.0, places=6)
        late = self.conn.execute("SELECT id FROM upcoming WHERE home='Arsenal' AND away='Wolves'").fetchone()[0]
        self.assertEqual(self.count("forecasts", f"WHERE upcoming_id={late}"), 0)
        nodds = self.conn.execute("SELECT id FROM upcoming WHERE home='Chelsea' AND away='Brighton'").fetchone()[0]
        models = {r[0] for r in self.conn.execute("SELECT model FROM forecasts WHERE upcoming_id=?", (nodds,))}
        self.assertEqual(models, {"dc", "elo"})        # pas de marché : pas de modèle « market_pre »

    def test_every_forecast_is_dated_before_kickoff(self):
        forecast.run(self.conn, ["E0"], fixtures_path=self.fx, now=NOW)
        bad = self.conn.execute("SELECT COUNT(*) FROM forecasts f JOIN upcoming u ON u.id=f.upcoming_id WHERE f.as_of >= u.kickoff").fetchone()[0]
        self.assertEqual(bad, 0)

    def test_rerun_adds_nothing_and_forecasts_are_immutable(self):
        forecast.run(self.conn, ["E0"], fixtures_path=self.fx, now=NOW)
        before = [tuple(r) for r in self.conn.execute("SELECT * FROM forecasts ORDER BY id")]
        out = forecast.run(self.conn, ["E0"], fixtures_path=self.fx, now=datetime(2026, 11, 20, 14, 0))
        self.assertEqual(out["new_forecasts"], 0)
        # cote qui bouge : nouvelle ligne datée, anciennes lignes intactes
        rows = ROWS.copy()
        rows[0] = "E0,05/12/2026,15:00,Arsenal,Chelsea,X,1.60,4.20,5.50,1.55,4.30,5.60,1.62,4.4,5.8"
        write_fixtures(self.fx, rows)
        out = forecast.run(self.conn, ["E0"], fixtures_path=self.fx, now=datetime(2026, 11, 21, 9, 0))
        self.assertGreater(out["new_forecasts"], 0)
        after = [tuple(r) for r in self.conn.execute("SELECT * FROM forecasts ORDER BY id")]
        self.assertEqual(after[:len(before)], before)

    def test_unknown_team_is_flagged_and_gets_no_signal(self):
        forecast.run(self.conn, ["E0"], fixtures_path=self.fx, now=NOW)
        r = self.conn.execute("SELECT * FROM forecasts WHERE model='dc' AND upcoming_id=(SELECT id FROM upcoming WHERE home='Mystery Town')").fetchone()
        self.assertEqual(r["flags"], "equipe_sans_historique")
        self.assertIsNone(r["sig_sel"])

    def test_too_little_history_makes_no_forecast(self):
        self.conn.execute("DELETE FROM matches")
        self.conn.commit()
        out = forecast.run(self.conn, ["E0"], fixtures_path=self.fx, now=NOW)
        self.assertEqual(out["new_forecasts"], 0)


class TestSeasons(unittest.TestCase):
    def test_current_season_and_codes(self):
        self.assertEqual(ingest.current_season(datetime(2026, 11, 20)), "2627")
        self.assertEqual(ingest.current_season(datetime(2027, 3, 1)), "2627")
        self.assertEqual(ingest.current_season(datetime(2027, 7, 1)), "2728")
        codes = ingest.season_codes(today=datetime(2026, 11, 20))
        self.assertEqual((codes[0], codes[-1], len(codes)), ("1516", "2627", 12))


class TestTracking(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = db.connect(Path(self.tmp.name) / "t.sqlite")
        seed_matches(self.conn)
        fx = Path(self.tmp.name) / "fixtures.csv"
        write_fixtures(fx, ROWS[:2])
        forecast.run(self.conn, ["E0"], fixtures_path=fx, now=NOW)

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def settle(self, home, away, kickoff, hg, ag, close=None):
        cur = self.conn.execute("INSERT INTO matches (league, season, kickoff, home, away, hg, ag) VALUES ('E0','2627',?,?,?,?,?)", (kickoff, home, away, hg, ag))
        if close:
            self.conn.execute("INSERT INTO odds_snapshots VALUES (?,?,?,?,?,?)", (cur.lastrowid, "AVG", "close", *close))
        self.conn.commit()

    def test_pending_before_result_then_settled(self):
        t = service.tracking(self.conn, "E0", now=datetime(2026, 12, 1))
        self.assertEqual((t["n_settled"], t["n_pending"]), (0, 2))
        self.settle("Arsenal", "Chelsea", "2026-12-05T15:00", 2, 1, close=(1.7, 3.9, 5.0))
        t = service.tracking(self.conn, "E0", now=datetime(2026, 12, 6))
        self.assertEqual((t["n_settled"], t["n_pending"]), (1, 1))
        self.assertEqual(t["recent"][0]["result"], "H")
        self.assertIn("market_close", t["models"])
        self.assertFalse(t["gate"]["reached"])

    def test_forecast_made_after_kickoff_is_never_used(self):
        up = self.conn.execute("SELECT id FROM upcoming WHERE home='Arsenal'").fetchone()[0]
        self.conn.execute("INSERT INTO forecasts (upcoming_id, as_of, model, p_h, p_d, p_a) VALUES (?,?,?,?,?,?)", (up, "2026-12-05T18:00:00", "dc", .99, .005, .005))
        self.settle("Arsenal", "Chelsea", "2026-12-05T15:00", 0, 3)
        t = service.tracking(self.conn, "E0", now=datetime(2026, 12, 6))
        self.assertLess(t["recent"][0]["model"][0], 0.9)       # la prévision tardive (0,99) est ignorée

    def test_unrelated_result_far_in_time_does_not_settle(self):
        self.settle("Arsenal", "Chelsea", "2027-02-01T15:00", 1, 1)   # une autre rencontre, mois plus tard
        t = service.tracking(self.conn, "E0", now=datetime(2027, 2, 2))
        self.assertEqual(t["n_settled"], 0)

    def test_upcoming_listing_exposes_edge_and_hides_started_matches(self):
        up = service.forecasts_upcoming(self.conn, "E0", now=datetime(2026, 11, 22))["items"]
        self.assertEqual(len(up), 2)
        a = up[0]
        self.assertAlmostEqual(sum(a["model"]), 1.0, places=6)
        self.assertAlmostEqual(sum(a["market"]), 1.0, places=6)
        self.assertAlmostEqual(sum(a["edge"]), 0.0, places=6)
        later = service.forecasts_upcoming(self.conn, "E0", now=datetime(2026, 12, 5, 16, 0))["items"]
        self.assertEqual([i["home"] for i in later], ["Wolves"])


if __name__ == "__main__":
    unittest.main()
