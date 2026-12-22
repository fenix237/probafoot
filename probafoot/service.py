"""Couche de service : toute la logique des réponses de l'API (sans dépendance web, donc testable seule)."""
import json
from datetime import datetime, timedelta

from . import market, metrics
from .dixoncoles import DixonColes, markets

MODELS = ("market", "elo", "dc", "dc_ctx")
_MODEL_CACHE = {}
_PERF_CACHE = {}  # un run est immuable : son résultat ne change jamais


class NotFound(Exception):
    pass


def leagues(conn):
    return [dict(r) for r in conn.execute(
        "SELECT league, COUNT(*) AS matches, MIN(season) AS first_season, MAX(season) AS last_season, "
        "MAX(kickoff) AS last_kickoff FROM matches GROUP BY league ORDER BY league")]


def teams(conn, league):
    return [r[0] for r in conn.execute(
        "SELECT DISTINCT home FROM matches WHERE league = ? ORDER BY home", (league,))]


def runs(conn, league=None, limit=20):
    q = "SELECT run_id, league, seasons, created_at, summary FROM runs"
    args = []
    if league:
        q += " WHERE league = ?"
        args.append(league)
    q += " ORDER BY created_at DESC LIMIT ?"
    args.append(limit)
    out = []
    for r in conn.execute(q, args):
        d = dict(r)
        d["seasons"] = json.loads(d["seasons"])
        d["summary"] = json.loads(d["summary"])
        out.append(d)
    return out


def resolve_run(conn, run_id=None, league=None):
    if run_id:
        row = conn.execute("SELECT run_id FROM runs WHERE run_id = ?", (run_id,)).fetchone()
    else:
        q = "SELECT run_id FROM runs" + (" WHERE league = ?" if league else "") + " ORDER BY created_at DESC LIMIT 1"
        row = conn.execute(q, (league,) if league else ()).fetchone()
    if not row:
        raise NotFound("Aucun backtest enregistré : lancez `python -m probafoot backtest`.")
    return row[0]


def _preds_by_match(conn, run_id):
    out = {}
    for r in conn.execute("SELECT match_id, model, p_h, p_d, p_a, as_of FROM predictions WHERE run_id = ?", (run_id,)):
        out.setdefault(r["match_id"], {})[r["model"]] = [r["p_h"], r["p_d"], r["p_a"]]
        out[r["match_id"]]["_as_of"] = r["as_of"]
    return out


def _odds_for(conn, mid):
    d = {}
    for r in conn.execute("SELECT bookmaker, kind, odd_h, odd_d, odd_a FROM odds_snapshots WHERE match_id = ?", (mid,)):
        d.setdefault(r["kind"], {})[r["bookmaker"]] = [r["odd_h"], r["odd_d"], r["odd_a"]]
    return d


def _outcome(hg, ag):
    return 0 if hg > ag else 1 if hg == ag else 2


def matches(conn, league=None, season=None, run_id=None, limit=50, offset=0):
    run_id = resolve_run(conn, run_id, league)
    preds = _preds_by_match(conn, run_id)
    ids = list(preds)
    if not ids:
        return {"run_id": run_id, "total": 0, "items": []}
    q = "SELECT * FROM matches WHERE id IN (%s)" % ",".join("?" * len(ids))
    args = list(ids)
    if league:
        q += " AND league = ?"
        args.append(league)
    if season:
        q += " AND season = ?"
        args.append(season)
    rows = conn.execute(q + " ORDER BY kickoff DESC", args).fetchall()
    total = len(rows)
    items = []
    for r in rows[offset:offset + limit]:
        p = preds[r["id"]]
        taken = _odds_for(conn, r["id"]).get("pre", {}).get("B365")
        ev = [round(market.ev(p["dc"][i], taken[i]), 4) for i in range(3)] if taken and "dc" in p else None
        items.append({
            "id": r["id"], "league": r["league"], "season": r["season"], "kickoff": r["kickoff"],
            "home": r["home"], "away": r["away"], "hg": r["hg"], "ag": r["ag"],
            "result": "HDA"[_outcome(r["hg"], r["ag"])],
            "probs": {m: p[m] for m in MODELS if m in p},
            "odds_b365_pre": taken, "ev_dc": ev, "as_of": p["_as_of"],
        })
    return {"run_id": run_id, "total": total, "items": items}


def match_detail(conn, match_id, run_id=None):
    r = conn.execute("SELECT * FROM matches WHERE id = ?", (match_id,)).fetchone()
    if not r:
        raise NotFound(f"Match {match_id} introuvable")
    run_id = resolve_run(conn, run_id, r["league"])
    probs = _preds_by_match(conn, run_id).get(match_id, {})
    events = [{"event_type": e["event_type"], "occurred_at": e["occurred_at"], "known_at": e["known_at"],
               "source": e["source"], "payload": json.loads(e["payload"])}
              for e in conn.execute("SELECT * FROM events WHERE match_id = ? ORDER BY known_at", (match_id,))]
    odds = _odds_for(conn, match_id)
    close = None
    for b in ("PS", "B365", "AVG"):
        if b in odds.get("close", {}):
            close = market.devig_power(odds["close"][b])
            break
    return {
        "id": r["id"], "league": r["league"], "season": r["season"], "kickoff": r["kickoff"],
        "home": r["home"], "away": r["away"], "hg": r["hg"], "ag": r["ag"],
        "result": "HDA"[_outcome(r["hg"], r["ag"])], "run_id": run_id, "as_of": probs.pop("_as_of", None),
        "probs": probs, "odds": odds, "close_fair_probs": close, "events": events,
    }


def performance(conn, run_id=None, league=None):
    run_id = resolve_run(conn, run_id, league)
    if run_id in _PERF_CACHE:
        return _PERF_CACHE[run_id]
    run = conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
    rows = conn.execute(
        "SELECT p.match_id, p.model, p.p_h, p.p_d, p.p_a, m.kickoff, m.hg, m.ag FROM predictions p "
        "JOIN matches m ON m.id = p.match_id WHERE p.run_id = ? ORDER BY m.kickoff", (run_id,)).fetchall()
    per = {}
    outs = {}
    kick = {}
    for r in rows:
        per.setdefault(r["model"], {})[r["match_id"]] = [r["p_h"], r["p_d"], r["p_a"]]
        outs[r["match_id"]] = _outcome(r["hg"], r["ag"])
        kick[r["match_id"]] = r["kickoff"]
    order = sorted(outs, key=lambda i: kick[i])
    result = {"run_id": run_id, "league": run["league"], "seasons": json.loads(run["seasons"]),
              "n": len(order), "models": {}, "paired": {}, "calibration": [], "cumulative": []}
    for name, d in per.items():
        ps = [d[i] for i in order if i in d]
        os_ = [outs[i] for i in order if i in d]
        s = metrics.score(ps, os_)
        s["ece"] = metrics.ece(ps, os_)
        result["models"][name] = s
    if "market" in per:
        for name in per:
            if name == "market":
                continue
            diffs = [metrics.log_loss(per[name][i], outs[i]) - metrics.log_loss(per["market"][i], outs[i]) for i in order]
            lo, hi = metrics.bootstrap_ci(diffs)
            result["paired"][name + "_vs_market"] = {"mean": metrics.mean(diffs), "lo": lo, "hi": hi,
                                                     "verdict": "meilleur" if hi < 0 else "moins bon" if lo > 0 else "indistinguable"}
        for name in ("dc",):
            if name in per:
                ps = [per[name][i] for i in order]
                result["calibration"] = [{"lo": a, "hi": b, "n": n, "p_mean": pm, "freq": fr}
                                         for a, b, n, pm, fr in metrics.calibration(ps, [outs[i] for i in order])]
                cm = cd = 0.0
                for k, i in enumerate(order, 1):
                    cm += metrics.log_loss(per["market"][i], outs[i])
                    cd += metrics.log_loss(per[name][i], outs[i])
                    if k % 10 == 0 or k == len(order):
                        result["cumulative"].append({"n": k, "date": kick[i][:10], "market": cm / k, "dc": cd / k})
    if "anchor" in per and "market_pre" in per:
        diffs = [metrics.log_loss(per["anchor"][i], outs[i]) - metrics.log_loss(per["market_pre"][i], outs[i]) for i in order]
        lo, hi = metrics.bootstrap_ci(diffs)
        result["paired"]["anchor_vs_market_pre"] = {"mean": metrics.mean(diffs), "lo": lo, "hi": hi,
                                                    "verdict": "meilleur" if hi < 0 else "moins bon" if lo > 0 else "indistinguable"}
    summ = json.loads(run["summary"])
    result["anchor"] = summ.get("anchor")
    result["bets_anchor"] = summ.get("bets_anchor")
    result["bets"] = json.loads(run["summary"]).get("bets")
    _PERF_CACHE[run_id] = result
    return result


def predict(conn, league, home, away):
    known = set(teams(conn, league))
    if not known:
        raise NotFound(f"Ligue {league} inconnue")
    for t in (home, away):
        if t not in known:
            raise NotFound(f"Équipe inconnue dans {league} : {t}")
    if home == away:
        raise NotFound("Deux équipes différentes requises")
    stamp = conn.execute("SELECT MAX(kickoff), COUNT(*) FROM matches WHERE league = ?", (league,)).fetchone()
    stamp = tuple(stamp)
    cached = _MODEL_CACHE.get(league)
    if not cached or cached[0] != stamp:
        rows = conn.execute("SELECT kickoff, home, away, hg, ag FROM matches WHERE league = ? ORDER BY kickoff",
                            (league,)).fetchall()
        data = [(datetime.fromisoformat(r["kickoff"]).toordinal(), r["home"], r["away"], r["hg"], r["ag"]) for r in rows]
        last = data[-1][0]
        dc = DixonColes().fit([d for d in data if d[0] >= last - 4 * 365], last)
        _MODEL_CACHE[league] = cached = (stamp, dc)
    dc = cached[1]
    m = dc.matrix(home, away)
    lam, mu = dc.rates(home, away)
    mk = markets(m)
    top = sorted(((x, y, v) for x, r in enumerate(m) for y, v in enumerate(r)), key=lambda t: -t[2])[:6]
    return {
        "league": league, "home": home, "away": away, "model": "dixon-coles", "trained_until": stamp[0],
        "expected_goals": {"home": lam, "away": mu}, "rho": dc.rho,
        "markets": {k: {"p": v, "fair_odds": 1 / v if v > 0 else None} for k, v in mk.items()},
        "top_scores": [{"score": f"{x}-{y}", "p": v} for x, y, v in top],
        "notice": "Estimation statistique, pas une certitude. Sans compositions ni blessures. Aucune garantie de gain.",
    }


def _latest_ticks(conn, event_id):
    """Dernière cote de chaque bookmaker et première cote observée (ouverture)."""
    rows = conn.execute("SELECT bookmaker, captured_at, odd_h, odd_d, odd_a FROM odds_ticks WHERE event_id = ? ORDER BY captured_at", (event_id,)).fetchall()
    first, last = {}, {}
    for r in rows:
        o = [r["odd_h"], r["odd_d"], r["odd_a"]]
        first.setdefault(r["bookmaker"], o)
        last[r["bookmaker"]] = (o, r["captured_at"])
    return first, last


def _consensus(books):
    """Moyenne des probabilités sans marge de plusieurs bookmakers."""
    ps = [market.devig_power(o) for o in books]
    return [sum(p[i] for p in ps) / len(ps) for i in range(3)] if ps else None


def upcoming(conn, league=None, limit=30, now=None):
    """Matchs à venir avec cotes captées, mouvement depuis l'ouverture et, si possible, estimation du modèle."""
    now_s = (now or datetime.utcnow()).strftime("%Y-%m-%dT%H:%M")
    q = "SELECT * FROM fixtures WHERE commence >= ?" + (" AND league = ?" if league else "") + " ORDER BY commence LIMIT ?"
    args = [now_s] + ([league] if league else []) + [limit]
    items = []
    for f in conn.execute(q, args).fetchall():
        first, last = _latest_ticks(conn, f["event_id"])
        if not last:
            continue
        cur = {b: v[0] for b, v in last.items()}
        best = []
        for i in range(3):
            bk = max(cur, key=lambda b: cur[b][i])
            best.append({"odds": cur[bk][i], "bookmaker": bk})
        fair = _consensus(list(cur.values()))
        opening = _consensus([first[b] for b in cur])
        item = {
            "event_id": f["event_id"], "league": f["league"], "commence": f["commence"], "home": f["home"], "away": f["away"],
            "n_books": len(cur), "best": best, "fair": fair,
            "move": [fair[i] - opening[i] for i in range(3)] if opening else None,
            "last_capture": max(v[1] for v in last.values()),
            "model": None, "ev": None, "resolved": bool(f["home_db"] and f["away_db"]),
        }
        if item["resolved"]:
            try:
                pr = predict(conn, f["league"], f["home_db"], f["away_db"])
                m = [pr["markets"]["1"]["p"], pr["markets"]["X"]["p"], pr["markets"]["2"]["p"]]
                item["model"] = m
                item["ev"] = [market.ev(m[i], best[i]["odds"]) for i in range(3)]
            except NotFound:
                pass
        items.append(item)
    return {"items": items, "as_of": now_s}


def capture_status(conn):
    last = [dict(r) for r in conn.execute(
        "SELECT l.* FROM capture_log l JOIN (SELECT league, MAX(id) mid FROM capture_log GROUP BY league) m ON l.id = m.mid ORDER BY l.league")]
    tot = conn.execute("SELECT (SELECT COUNT(*) FROM fixtures), (SELECT COUNT(*) FROM odds_ticks), "
                       "(SELECT COUNT(*) FROM fixtures WHERE home_db IS NULL OR away_db IS NULL)").fetchone()
    return {"leagues": last, "fixtures": tot[0], "ticks": tot[1], "unresolved_fixtures": tot[2]}


# ---------------------------------------------------------------- matchs futurs : prévisions figées et suivi
GATE_DAYS, GATE_MATCHES = 90, 300   # porte du cahier des charges : 3 mois de suivi et un échantillon suffisant


def _fc_latest(conn, uid, before=None):
    out = {}
    q = "SELECT * FROM forecasts WHERE upcoming_id = ?" + (" AND as_of < ?" if before else "") + " ORDER BY as_of, id"
    for r in conn.execute(q, (uid, before) if before else (uid,)):
        out[r["model"]] = r        # la dernière ligne de chaque modèle l'emporte
    return out


def _probs(r):
    return [r["p_h"], r["p_d"], r["p_a"]]


def forecasts_upcoming(conn, league=None, limit=60, now=None):
    from .forecast import GUARD, iso, now_utc
    now = now or now_utc()
    q = "SELECT * FROM upcoming WHERE kickoff > ?" + (" AND league = ?" if league else "") + " ORDER BY kickoff LIMIT ?"
    args = [iso(now + GUARD)[:16]] + ([league] if league else []) + [limit]
    items = []
    for u in conn.execute(q, args).fetchall():
        fc = _fc_latest(conn, u["id"])
        if "dc" not in fc:
            continue
        dc = fc["dc"]
        odds = {}
        for r in conn.execute("SELECT bookmaker, odd_h, odd_d, odd_a, captured_at FROM upcoming_odds WHERE upcoming_id = ? ORDER BY captured_at", (u["id"],)):
            odds[r["bookmaker"]] = {"odds": [r["odd_h"], r["odd_d"], r["odd_a"]], "at": r["captured_at"]}
        mkt = [dc["mkt_h"], dc["mkt_d"], dc["mkt_a"]] if dc["mkt_h"] is not None else None
        taken = odds.get("B365", {}).get("odds")
        items.append({
            "id": u["id"], "league": u["league"], "kickoff": u["kickoff"], "home": u["home"], "away": u["away"],
            "model": _probs(dc), "elo": _probs(fc["elo"]) if "elo" in fc else None, "market": mkt,
            "edge": [dc[k] - m for k, m in zip(("p_h", "p_d", "p_a"), mkt)] if mkt else None,
            "ev": [market.ev(_probs(dc)[i], taken[i]) for i in range(3)] if taken else None,
            "odds_b365": taken,
            "signal": {"sel": dc["sig_sel"], "odds": dc["sig_odds"], "ev": dc["sig_ev"]} if dc["sig_sel"] is not None else None,
            "flags": dc["flags"].split(",") if dc["flags"] else [], "as_of": dc["as_of"],
            "n_forecasts": conn.execute("SELECT COUNT(*) FROM forecasts WHERE upcoming_id = ? AND model = 'dc'", (u["id"],)).fetchone()[0],
        })
    return {"items": items, "as_of": iso(now)}


def _find_result(conn, u):
    ko = datetime.fromisoformat(u["kickoff"])
    lo, hi = (ko - timedelta(days=3)).strftime("%Y-%m-%dT%H:%M"), (ko + timedelta(days=3)).strftime("%Y-%m-%dT%H:%M")
    return conn.execute("SELECT * FROM matches WHERE league=? AND home=? AND away=? AND kickoff BETWEEN ? AND ? ORDER BY kickoff LIMIT 1",
                        (u["league"], u["home"], u["away"], lo, hi)).fetchone()


def tracking(conn, league=None, now=None):
    """Bilan du suivi en conditions réelles : prévisions figées avant le match, comparées au résultat et au marché."""
    from .forecast import iso, now_utc
    now = now or now_utc()
    q = "SELECT * FROM upcoming" + (" WHERE league = ?" if league else "") + " ORDER BY kickoff"
    ups = conn.execute(q, (league,) if league else ()).fetchall()
    first = conn.execute("SELECT MIN(as_of) FROM forecasts WHERE model = 'dc'").fetchone()[0]
    per = {"dc": [], "elo": [], "market_pre": [], "market_close": []}
    outs, recent, bets = [], [], []
    pending = 0
    for u in ups:
        fc = _fc_latest(conn, u["id"])
        if "dc" not in fc:
            continue
        m = _find_result(conn, u)
        if m is None:
            pending += 1
            continue
        o = _outcome(m["hg"], m["ag"])
        fc = _fc_latest(conn, u["id"], before=m["kickoff"])        # dernière prévision datée d'avant le match
        if "dc" not in fc or "market_pre" not in fc:
            continue
        close = None
        d = _odds_for(conn, m["id"]).get("close", {})
        for b in ("PS", "AVG", "B365"):
            if b in d:
                close = market.devig_power(d[b])
                break
        outs.append(o)
        for k in ("dc", "elo", "market_pre"):
            per[k].append(_probs(fc[k]) if k in fc else None)
        per["market_close"].append(close)
        dc = fc["dc"]
        if dc["sig_sel"] is not None:
            win = dc["sig_sel"] == o
            bets.append({"odds": dc["sig_odds"], "win": win, "clv": market.clv(dc["sig_odds"], close[dc["sig_sel"]]) if close else None})
        recent.append({"kickoff": u["kickoff"], "home": u["home"], "away": u["away"], "hg": m["hg"], "ag": m["ag"], "result": "HDA"[o],
                       "model": _probs(dc), "market": _probs(fc["market_pre"]), "signal": dc["sig_sel"] is not None})
    n = len(outs)
    res = {"n_settled": n, "n_pending": pending, "first_forecast": first, "models": {}, "paired": {}, "bets": None,
           "recent": sorted(recent, key=lambda r: r["kickoff"], reverse=True)[:20], "league": league}
    days = (now - datetime.fromisoformat(first)).days if first else 0
    res["gate"] = {"days": days, "days_needed": GATE_DAYS, "matches": n, "matches_needed": GATE_MATCHES,
                   "reached": days >= GATE_DAYS and n >= GATE_MATCHES}

    def pairs(a, b):
        idx = [i for i in range(n) if per[a][i] is not None and per[b][i] is not None]
        return idx
    for k in ("dc", "elo", "market_pre", "market_close"):
        idx = [i for i in range(n) if per[k][i] is not None]
        if idx:
            sc = metrics.score([per[k][i] for i in idx], [outs[i] for i in idx])
            res["models"][k] = sc
    for a, b in (("dc", "market_pre"), ("dc", "market_close")):
        idx = pairs(a, b)
        if len(idx) >= 20:
            diffs = [metrics.log_loss(per[a][i], outs[i]) - metrics.log_loss(per[b][i], outs[i]) for i in idx]
            lo, hi = metrics.bootstrap_ci(diffs)
            res["paired"][f"{a}_vs_{b}"] = {"n": len(idx), "mean": metrics.mean(diffs), "lo": lo, "hi": hi,
                                            "verdict": "meilleur" if hi < 0 else "moins bon" if lo > 0 else "indistinguable"}
    if bets:
        profit = [(x["odds"] - 1) if x["win"] else -1.0 for x in bets]
        clvs = [x["clv"] for x in bets if x["clv"] is not None]
        lo, hi = metrics.bootstrap_ci(profit)
        res["bets"] = {"n": len(bets), "roi": metrics.mean(profit), "roi_lo": lo, "roi_hi": hi,
                       "clv": metrics.mean(clvs) if clvs else None, "n_clv": len(clvs)}
    return res


# ---------------------------------------------------------------- tableau des matchs : jour, résultats, prédictions
PRE_ORDER = ("PS", "AVG", "B365")     # prix avant match de référence (comme le backtest)
_RETRO_CACHE = {}                     # (ligue, lundi) -> Dixon-Coles calé sur les résultats connus avant ce lundi


def _upcoming_for(conn, m):
    """Ligne `upcoming` correspondant à un match joué (mêmes équipes, à 3 jours près)."""
    ko = datetime.fromisoformat(m["kickoff"])
    lo, hi = (ko - timedelta(days=3)).strftime("%Y-%m-%dT%H:%M"), (ko + timedelta(days=3)).strftime("%Y-%m-%dT%H:%M")
    return conn.execute("SELECT * FROM upcoming WHERE league=? AND home=? AND away=? AND kickoff BETWEEN ? AND ? ORDER BY kickoff LIMIT 1",
                        (m["league"], m["home"], m["away"], lo, hi)).fetchone()


def _backtest_probs(conn, m):
    """Prévisions « à la date » du dernier backtest de la ligue qui contient ce match."""
    out, run = {}, None
    for r in conn.execute("SELECT p.run_id, p.model, p.p_h, p.p_d, p.p_a FROM predictions p JOIN runs r ON r.run_id = p.run_id "
                          "WHERE p.match_id = ? ORDER BY r.created_at DESC", (m["id"],)):
        run = run or r["run_id"]
        if r["run_id"] == run:
            out[r["model"]] = [r["p_h"], r["p_d"], r["p_a"]]
    return out


def _retro_model(conn, league, kickoff):
    """Dixon-Coles calé sur les seuls résultats connus avant le lundi de la semaine du match (aucune fuite)."""
    from . import forecast
    day = datetime.fromisoformat(kickoff[:10])
    monday = day - timedelta(days=day.weekday())
    key = (league, monday.date().isoformat())
    if key not in _RETRO_CACHE:
        dc, _, n = forecast.fit_league(conn, league, monday)
        _RETRO_CACHE[key] = dc if n >= 200 else None
    return _RETRO_CACHE[key]


def _pre_market(odds):
    for b in PRE_ORDER:
        if b in odds.get("pre", {}):
            return market.devig_power(odds["pre"][b])
    return None


def _argmax(p):
    return max(range(3), key=lambda i: p[i]) if p else None


def _extras(conn, league, home, away):
    """Buts attendus, scores probables et marchés dérivés du modèle actuel (None si équipe inconnue)."""
    try:
        pr = predict(conn, league, home, away)
    except NotFound:
        return None
    mk = pr["markets"]
    return {"xg": [pr["expected_goals"]["home"], pr["expected_goals"]["away"]], "top_scores": pr["top_scores"][:3],
            "over25": mk["over_2.5"]["p"], "btts": mk["btts_yes"]["p"], "p": [mk["1"]["p"], mk["X"]["p"], mk["2"]["p"]]}


def _played_item(conn, m, retro=True):
    odds = _odds_for(conn, m["id"])
    o = _outcome(m["hg"], m["ag"])
    item = {"kind": "match", "id": m["id"], "league": m["league"], "kickoff": m["kickoff"], "home": m["home"], "away": m["away"],
            "status": "played", "score": [m["hg"], m["ag"]], "result": "HDA"[o],
            "model": None, "elo": None, "source": None, "as_of": None, "signal": None, "flags": [],
            "market": _pre_market(odds), "odds": odds.get("pre", {}).get("B365")}
    u = _upcoming_for(conn, m)
    fc = _fc_latest(conn, u["id"], before=m["kickoff"]) if u else {}
    if "dc" in fc:                                    # prévision réellement figée avant le match
        dc = fc["dc"]
        item.update(model=_probs(dc), elo=_probs(fc["elo"]) if "elo" in fc else None, source="frozen", as_of=dc["as_of"],
                    flags=dc["flags"].split(",") if dc["flags"] else [])
        if dc["sig_sel"] is not None:
            item["signal"] = {"sel": dc["sig_sel"], "odds": dc["sig_odds"], "ev": dc["sig_ev"], "win": dc["sig_sel"] == o}
    else:
        bt = _backtest_probs(conn, m)
        if "dc" in bt:                                # rejeu « à la date » du backtest
            item.update(model=bt["dc"], elo=bt.get("elo"), source="backtest")
        elif retro:                                   # recalcul a posteriori avec les seules données d'avant la semaine
            dc = _retro_model(conn, m["league"], m["kickoff"])
            if dc and m["home"] in dc.att and m["away"] in dc.att:
                item.update(model=list(dc.predict(m["home"], m["away"])), source="retro")
    item["pick"] = _argmax(item["model"])
    item["hit"] = item["pick"] == o if item["model"] else None
    item["market_hit"] = _argmax(item["market"]) == o if item["market"] else None
    return item


def _upcoming_item(conn, u, now_s, extras=True):
    fc = _fc_latest(conn, u["id"])
    odds = {}
    for r in conn.execute("SELECT bookmaker, odd_h, odd_d, odd_a FROM upcoming_odds WHERE upcoming_id = ? ORDER BY captured_at", (u["id"],)):
        odds[r["bookmaker"]] = [r["odd_h"], r["odd_d"], r["odd_a"]]
    item = {"kind": "upcoming", "id": u["id"], "league": u["league"], "kickoff": u["kickoff"], "home": u["home"], "away": u["away"],
            "status": "upcoming" if u["kickoff"] > now_s else "pending", "score": None, "result": None,
            "model": None, "elo": None, "source": None, "as_of": None, "signal": None, "flags": [], "market": None,
            "odds": odds.get("B365"), "pick": None, "hit": None, "market_hit": None, "extras": None}
    if "dc" in fc:
        dc = fc["dc"]
        item.update(model=_probs(dc), elo=_probs(fc["elo"]) if "elo" in fc else None, source="frozen", as_of=dc["as_of"],
                    market=[dc["mkt_h"], dc["mkt_d"], dc["mkt_a"]] if dc["mkt_h"] is not None else None,
                    flags=dc["flags"].split(",") if dc["flags"] else [], pick=_argmax(_probs(dc)))
        if dc["sig_sel"] is not None:
            item["signal"] = {"sel": dc["sig_sel"], "odds": dc["sig_odds"], "ev": dc["sig_ev"]}
    if extras:
        item["extras"] = _extras(conn, u["league"], u["home"], u["away"])
        if item["model"] is None and item["extras"]:   # aucune prévision figée : estimation du modèle actuel, signalée comme telle
            item.update(model=item["extras"]["p"], source="live", pick=_argmax(item["extras"]["p"]))
    return item


def board(conn, date_from, date_to, league=None, now=None):
    """Tous les matchs d'une période (dates UK, AAAA-MM-JJ) : joués avec résultat et pronostic, ou à venir avec prévision figée."""
    from .forecast import iso, now_utc
    now_s = iso(now or now_utc())[:16]
    lo, hi = f"{date_from}T00:00", f"{date_to}T23:59"
    lg, la = (" AND league = ?", [league]) if league else ("", [])
    played = conn.execute("SELECT * FROM matches WHERE kickoff BETWEEN ? AND ?" + lg + " ORDER BY kickoff", [lo, hi] + la).fetchall()
    items = [_played_item(conn, m) for m in played]
    seen = {(i["league"], i["home"], i["away"]) for i in items}
    for u in conn.execute("SELECT * FROM upcoming WHERE kickoff BETWEEN ? AND ?" + lg + " ORDER BY kickoff", [lo, hi] + la).fetchall():
        if (u["league"], u["home"], u["away"]) in seen or _find_result(conn, u) is not None:
            continue                                  # déjà joué : le résultat remplace la prévision
        items.append(_upcoming_item(conn, u, now_s))
    items.sort(key=lambda i: (i["kickoff"], i["league"], i["home"]))
    judged = [i for i in items if i["hit"] is not None]
    both = [i for i in judged if i["market_hit"] is not None]
    summary = {"played": sum(i["status"] == "played" for i in items), "upcoming": sum(i["status"] == "upcoming" for i in items),
               "pending": sum(i["status"] == "pending" for i in items), "judged": len(judged),
               "model_hits": sum(i["hit"] for i in judged), "both": len(both),
               "model_hits_both": sum(i["hit"] for i in both), "market_hits": sum(i["market_hit"] for i in both)}
    prev = conn.execute("SELECT MAX(kickoff) FROM matches WHERE kickoff < ?" + lg, [lo] + la).fetchone()[0]
    nxt = conn.execute("SELECT MIN(kickoff) FROM upcoming WHERE kickoff > ?" + lg, [hi] + la).fetchone()[0]
    return {"from": date_from, "to": date_to, "league": league, "now": now_s, "items": items, "summary": summary,
            "prev_day": prev[:10] if prev else None, "next_day": nxt[:10] if nxt else None}


def fixture(conn, kind, fid, now=None):
    """Fiche complète d'un match du tableau : `match` (joué) ou `upcoming` (à venir)."""
    from .forecast import iso, now_utc
    if kind == "match":
        m = conn.execute("SELECT * FROM matches WHERE id = ?", (fid,)).fetchone()
        if not m:
            raise NotFound(f"Match {fid} introuvable")
        item = _played_item(conn, m)
        item["all_odds"] = _odds_for(conn, fid)
        item["extras"] = None
        return item
    u = conn.execute("SELECT * FROM upcoming WHERE id = ?", (fid,)).fetchone()
    if not u:
        raise NotFound(f"Match à venir {fid} introuvable")
    m = _find_result(conn, u)
    if m is not None:
        return fixture(conn, "match", m["id"])
    item = _upcoming_item(conn, u, iso(now or now_utc())[:16])
    item["history"] = [{"as_of": r["as_of"], "p": _probs(r)} for r in
                       conn.execute("SELECT * FROM forecasts WHERE upcoming_id = ? AND model = 'dc' ORDER BY as_of", (fid,))]
    item["all_odds"] = {"pre": {r["bookmaker"]: [r["odd_h"], r["odd_d"], r["odd_a"]] for r in conn.execute(
        "SELECT bookmaker, odd_h, odd_d, odd_a FROM upcoming_odds WHERE upcoming_id = ? ORDER BY captured_at", (fid,))}}
    item["markets"] = None
    if item["extras"]:
        pr = predict(conn, u["league"], u["home"], u["away"])
        item["markets"] = {k: v["p"] for k, v in pr["markets"].items()}
        item["extras"]["top_scores"] = pr["top_scores"]
    return item
