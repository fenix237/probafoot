"""Passage de mise à jour complet : résultats récents, matchs à venir, prévisions figées, backtest si nécessaire.

Chaque étape est isolée : si l'une échoue (source indisponible, par exemple), les suivantes s'exécutent quand même
et l'échec est rapporté. Conçu pour être lancé toutes les quelques heures (planificateur Windows, cron, Docker).
"""
import io
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone

from . import backtest, forecast, ingest, service


def backtest_due(conn, league, hours, now=None):
    """Vrai si aucun backtest n'existe pour cette ligue ou si le dernier date de plus de `hours` heures."""
    now = now or datetime.now(timezone.utc).replace(tzinfo=None)
    row = conn.execute("SELECT created_at FROM runs WHERE league = ? ORDER BY created_at DESC LIMIT 1", (league,)).fetchone()
    if row is None:
        return True
    return now - datetime.fromisoformat(row[0]) >= timedelta(hours=hours)


def default_test_seasons(today=None):
    """Les 3 dernières saisons complètes (la saison en cours est incomplète)."""
    return ingest.season_codes(today=today)[-4:-1]


def run(conn, leagues, offline=False, fixtures_path=None, backtest_hours=24, test_seasons=None, now=None):
    now = now or datetime.now(timezone.utc).replace(tzinfo=None)
    report = {"started": forecast.iso(now), "steps": {}, "errors": []}

    def step(name, fn):
        try:
            report["steps"][name] = fn()
        except Exception as exc:  # une étape en échec ne bloque pas les autres
            report["steps"][name] = None
            report["errors"].append(f"{name}: {type(exc).__name__}: {exc}")

    def do_ingest():
        refresh = () if offline else (ingest.current_season(now),)
        buf = io.StringIO()
        with redirect_stdout(buf):
            n = ingest.ingest(conn, leagues, ingest.season_codes(today=now), fetch=not offline, refresh=refresh)
        warnings = [l.strip() for l in buf.getvalue().splitlines() if "impossible" in l]
        return {"new_matches": n, "warnings": warnings}

    def do_forecast():
        return forecast.run(conn, leagues, fixtures_path=fixtures_path, download=not offline and fixtures_path is None, now=now)

    def do_backtests():
        done = []
        if backtest_hours is None:
            return done
        seasons = test_seasons or default_test_seasons(now)
        for lg in leagues:
            if backtest_due(conn, lg, backtest_hours, now):
                r = backtest.run(conn, lg, seasons)
                done.append({"league": lg, "run_id": r["run_id"], "matches": len(r["outcomes"])})
        return done

    step("ingest", do_ingest)
    step("forecast", do_forecast)
    step("backtest", do_backtests)
    step("tracking", lambda: {k: v for k, v in service.tracking(conn, now=now).items() if k in ("n_settled", "n_pending", "gate")})
    report["ok"] = not report["errors"]
    return report
