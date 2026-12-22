#!/bin/sh
# Boucle de mise à jour : résultats récents + matchs à venir + prévisions figées, puis backtests de temps en temps.
# Variables : LEAGUES (ex. "E0 F1"), TEST_SEASONS (ex. "2324 2425 2526"), FORECAST_HOURS (défaut 6),
#             BACKTEST_EVERY (défaut 4 passages, soit une fois par jour), RUN_ONCE=1 pour un seul passage complet.
set -u
LEAGUES="${LEAGUES:-E0 F1}"
TEST_SEASONS="${TEST_SEASONS:-2324 2425 2526}"
FORECAST_HOURS="${FORECAST_HOURS:-6}"
BACKTEST_EVERY="${BACKTEST_EVERY:-4}"
i=0

while true; do
  echo "[refresh] $(date -u +%FT%TZ) résultats récents : $LEAGUES"
  python -m probafoot ingest --leagues $LEAGUES || echo "[refresh] import partiel (source indisponible ?), on continue avec ce qui est en base"
  echo "[refresh] matchs à venir et prévisions"
  python -m probafoot forecast --leagues $LEAGUES || echo "[refresh] prévisions en échec"
  if [ "${RUN_ONCE:-0}" = "1" ] || [ $((i % BACKTEST_EVERY)) -eq 0 ]; then
    for lg in $LEAGUES; do
      echo "[refresh] backtest $lg sur $TEST_SEASONS"
      python -m probafoot backtest --league "$lg" --test $TEST_SEASONS > /dev/null || echo "[refresh] backtest $lg en échec"
    done
  fi
  echo "[refresh] terminé"
  [ "${RUN_ONCE:-0}" = "1" ] && exit 0
  i=$((i + 1))
  sleep $((FORECAST_HOURS * 3600))
done
