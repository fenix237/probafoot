"""Prévisions des matchs futurs : import de fixtures.csv, prédictions figées avant le coup d'envoi, règlement.

Règles d'honnêteté :
- une prévision n'est jamais modifiée : si elle change, on ajoute une ligne datée (`as_of`) ;
- on ne prévoit plus un match une heure avant son coup d'envoi (les heures du fichier sont locales UK, UTC+0 ou +1) ;
- le règlement compare la dernière prévision datée d'avant le match au résultat et aux cotes de clôture.
"""
import csv
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import backtest, ingest, market
from .dixoncoles import DixonColes
from .elo import Elo

FIXTURES_URL = "https://www.football-data.co.uk/fixtures.csv"
RAW_DIR = ingest.RAW_DIR
GUARD = timedelta(hours=1)          # marge de fuseau : le coup d'envoi UTC est au plus tôt « heure locale - 1 h »
BOOKS = [("B365", "B365"), ("AVG", "Avg"), ("MAX", "Max")]
EDGE_MIN, EDGE_MAX = 0.03, 0.5      # mêmes seuils que le backtest


def now_utc():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


def download_fixtures():
    """Télécharge fixtures.csv ; en cas d'échec, retombe sur la dernière copie locale (ou None)."""
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    path = RAW_DIR / "fixtures.csv"
    try:
        data = ingest.http_get(FIXTURES_URL)
    except Exception as exc:
        print(f"  ! fixtures.csv indisponible ({type(exc).__name__}) : " + ("copie locale utilisée" if path.exists() else "aucune copie locale"))
        return path if path.exists() else None
    path.write_bytes(data)
    (RAW_DIR / f"fixtures_{now_utc():%Y%m%d}.csv").write_bytes(data)   # copie datée : historique des cotes avant match
    return path


def parse_fixtures(path, leagues):
    out = []
    with open(path, newline="", encoding="utf-8-sig", errors="replace") as fh:
        for row in csv.DictReader(fh):
            lg = row.get("Div", "")
            if lg not in leagues:
                continue
            ko = ingest.parse_kickoff(row.get("Date", ""), row.get("Time", ""))
            home, away = ingest.norm_team(row.get("HomeTeam", "")), ingest.norm_team(row.get("AwayTeam", ""))
            if not ko or not home or not away:
                continue
            odds = {}
            for bk, pre in BOOKS:
                o = [ingest._f(row, pre + c) for c in "HDA"]
                if all(o):
                    odds[bk] = tuple(o)
            out.append({"league": lg, "kickoff": ko.strftime("%Y-%m-%dT%H:%M"), "home": home, "away": away, "odds": odds})
    return out


def store_upcoming(conn, fixtures, captured_at):
    """Écrit les matchs à venir et leurs cotes (une ligne de cote seulement si elle a changé). Retourne les identifiants."""
    ids = []
    for f in fixtures:
        conn.execute("INSERT OR IGNORE INTO upcoming (league, kickoff, home, away, first_seen) VALUES (?,?,?,?,?)",
                     (f["league"], f["kickoff"], f["home"], f["away"], captured_at))
        uid = conn.execute("SELECT id FROM upcoming WHERE league=? AND kickoff=? AND home=? AND away=?",
                           (f["league"], f["kickoff"], f["home"], f["away"])).fetchone()[0]
        ids.append(uid)
        for bk, o in f["odds"].items():
            last = conn.execute("SELECT odd_h, odd_d, odd_a FROM upcoming_odds WHERE upcoming_id=? AND bookmaker=? ORDER BY captured_at DESC LIMIT 1",
                                (uid, bk)).fetchone()
            if last and tuple(last) == tuple(o):
                continue
            conn.execute("INSERT OR IGNORE INTO upcoming_odds VALUES (?,?,?,?,?,?)", (uid, bk, captured_at, *o))
    conn.commit()
    return ids


def fit_league(conn, league, now, train_years=4):
    """Elo et Dixon-Coles ajustés sur les seuls résultats connus avant `now`."""
    rows, _ = backtest.load(conn, league)
    cut = iso(now)[:16]
    rows = [r for r in rows if r["known_at"] < cut]
    elo, last_season, data = Elo(), None, []
    for r in sorted(rows, key=lambda r: r["known_at"]):
        if last_season is not None and r["season"] != last_season:
            elo.new_season()
        last_season = r["season"]
        elo.update(r["home"], r["away"], r["hg"], r["ag"])
        data.append((backtest._day(r["kickoff"]), r["home"], r["away"], r["hg"], r["ag"]))
    today = now.toordinal()
    dc = DixonColes().fit([d for d in data if d[0] >= today - int(train_years * 365)], today)
    return dc, elo, len(data)


def _latest_odds(conn, uid):
    cur = {}
    for r in conn.execute("SELECT bookmaker, odd_h, odd_d, odd_a FROM upcoming_odds WHERE upcoming_id=? ORDER BY captured_at", (uid,)):
        cur[r["bookmaker"]] = (r["odd_h"], r["odd_d"], r["odd_a"])
    return cur


def _last_forecast(conn, uid, model):
    return conn.execute("SELECT * FROM forecasts WHERE upcoming_id=? AND model=? ORDER BY as_of DESC, id DESC LIMIT 1", (uid, model)).fetchone()


def make_forecasts(conn, leagues, now=None, min_change=0.003):
    """Prévoit chaque match futur et ajoute une ligne par modèle quand la prévision ou le signal a changé."""
    now = now or now_utc()
    stamp, new_rows, matches = iso(now), 0, 0
    for lg in leagues:
        ups = conn.execute("SELECT * FROM upcoming WHERE league=? AND kickoff > ? ORDER BY kickoff", (lg, iso(now + GUARD)[:16])).fetchall()
        if not ups:
            continue
        dc, elo, n_known = fit_league(conn, lg, now)
        if n_known < 200:
            continue                                   # pas assez d'historique : aucune prévision inventée
        for u in ups:
            odds = _latest_odds(conn, u["id"])
            if "AVG" in odds:
                src = odds["AVG"]
            elif "B365" in odds:
                src = odds["B365"]
            else:
                src = None
            mkt = market.devig_power(src) if src else None
            flags = []
            if u["home"] not in dc.att or u["away"] not in dc.att:
                flags.append("equipe_sans_historique")
            p_dc, p_elo = dc.predict(u["home"], u["away"]), elo.predict(u["home"], u["away"])
            sig = (None, None, None)
            taken = odds.get("B365")
            if taken and not flags:
                best = max(range(3), key=lambda i: market.ev(p_dc[i], taken[i]))
                ev = market.ev(p_dc[best], taken[best])
                if EDGE_MIN <= ev <= EDGE_MAX:
                    sig = (best, taken[best], ev)
            matches += 1
            for model, p, s in (("dc", p_dc, sig), ("elo", p_elo, (None, None, None)), ("market_pre", mkt, (None, None, None))):
                if p is None:
                    continue
                last = _last_forecast(conn, u["id"], model)
                if last and max(abs(p[0] - last["p_h"]), abs(p[1] - last["p_d"]), abs(p[2] - last["p_a"])) < min_change \
                        and (last["sig_sel"], last["sig_odds"]) == (s[0], s[1]):
                    continue
                conn.execute("INSERT OR IGNORE INTO forecasts (upcoming_id, as_of, model, p_h, p_d, p_a, mkt_h, mkt_d, mkt_a, sig_sel, sig_odds, sig_ev, flags) "
                             "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                             (u["id"], stamp, model, *p, *(mkt or (None, None, None)), *s, ",".join(flags) or None))
                new_rows += 1
    conn.commit()
    return {"matches": matches, "new_forecasts": new_rows, "as_of": stamp}


def run(conn, leagues, fixtures_path=None, now=None, download=True):
    """Import des matchs à venir puis prévisions. fixtures_path : fichier local (tests, reprise hors ligne)."""
    now = now or now_utc()
    if fixtures_path is None and download:
        fixtures_path = download_fixtures()
    imported = 0
    if fixtures_path:
        fx = parse_fixtures(fixtures_path, leagues)
        imported = len(store_upcoming(conn, fx, iso(now)))
    out = make_forecasts(conn, leagues, now)
    out["imported"] = imported
    return out
