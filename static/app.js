// ProbaFoot : front sans build (ES modules). Parle à l'API /v1 du même serveur.
const API = new URLSearchParams(location.search).get("api") || "";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fr = (x, d = 1) => x.toFixed(d).replace(".", ",");
const pct = (x, d = 0) => `${fr(x * 100, d)} %`;
const sgn = (x, d = 1) => (x >= 0 ? "+" : "−") + fr(Math.abs(x) * 100, d) + " %";
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const MODEL = { market: "Marché (clôture)", market_pre: "Marché avant match", dc: "Dixon-Coles", elo: "Elo", dc_ctx: "DC + repos", anchor: "Modèle ancré" };
const LEAGUES = { E0: "Premier League", E1: "Championship", F1: "Ligue 1", F2: "Ligue 2", D1: "Bundesliga", SP1: "LaLiga", I1: "Serie A", N1: "Eredivisie", P1: "Liga Portugal", SC0: "Premiership" };
const lgName = (c) => LEAGUES[c] || c;
const SOURCE = {
  frozen: ["Prévision figée", "Enregistrée avant le coup d'envoi et jamais modifiée depuis."],
  backtest: ["Rejeu à la date", "Backtest : le modèle n'a utilisé que les résultats connus avant ce match."],
  retro: ["Recalcul a posteriori", "Calculé après coup, avec les seuls résultats connus avant la semaine du match."],
  live: ["Estimation actuelle", "Aucune prévision figée pour ce match : estimation du modèle à jour, non archivée."],
};
const ICON = {
  check: `<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>`,
  cross: `<svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>`,
  left: `<svg viewBox="0 0 24 24" width="18" height="18"><path d="M14.5 6l-6 6 6 6"/></svg>`,
  right: `<svg viewBox="0 0 24 24" width="18" height="18"><path d="M9.5 6l6 6-6 6"/></svg>`,
  cal: `<svg viewBox="0 0 24 24" width="22" height="22"><rect x="3.5" y="5" width="17" height="15" rx="3.5"/><path d="M3.5 10h17M8.5 3v4M15.5 3v4"/></svg>`,
  info: `<svg viewBox="0 0 20 20" width="18" height="18"><circle cx="10" cy="10" r="7.5"/><path d="M10 9v4.5M10 6.5v.01"/></svg>`,
};

/* ---------- Dates : l'API parle en heure anglaise, l'écran en heure locale ---------- */
const pad2 = (n) => String(n).padStart(2, "0");
const isoDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dayDate = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = dayDate(s); d.setDate(d.getDate() + n); return isoDay(d); };
const TODAY = isoDay(new Date());
const LONDON = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function ukDate(s) {
  const [d, t = "00:00"] = s.split("T"), [Y, M, D] = d.split("-").map(Number), [h, m] = t.split(":").map(Number);
  const guess = Date.UTC(Y, M - 1, D, h, m);
  const g = Object.fromEntries(LONDON.formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  return new Date(guess - (Date.UTC(+g.year, +g.month - 1, +g.day, +g.hour, +g.minute) - guess));
}
const hhmm = (s) => ukDate(s).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const longDay = (s) => dayDate(s).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const shortDay = (s) => dayDate(s).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
const stamp = (s) => `${dayDate(s.slice(0, 10)).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} à ${s.slice(11, 16)} UTC`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function relDay(s) {
  const n = Math.round((dayDate(s) - dayDate(TODAY)) / 864e5);
  return n === 0 ? "Aujourd'hui" : n === -1 ? "Hier" : n === 1 ? "Demain" : cap(longDay(s));
}

/* ---------- Données ---------- */
async function api(path) {
  let r;
  try { r = await fetch(API + path); } catch { throw new Error("API injoignable. Lancez : python -m uvicorn probafoot.api:app --port 8000"); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `Erreur ${r.status}`);
  return r.json();
}
const state = { league: "", perfLeague: "E0", leagues: null, back: "#/", extraFrom: null };
async function leagues() { if (!state.leagues) state.leagues = (await api("/v1/leagues")).items; return state.leagues; }
const board = (from, to) => api(`/v1/board?from=${from}&to=${to}${state.league ? `&league=${state.league}` : ""}`);

/* ---------- Thème, défilement ---------- */
const root = document.documentElement;
try { const t = localStorage.getItem("pf-theme"); if (t) root.dataset.theme = t; } catch {}
$("#theme").addEventListener("click", () => {
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("pf-theme", root.dataset.theme); } catch {}
});
const onScroll = () => document.body.classList.toggle("scrolled", scrollY > 8);
addEventListener("scroll", onScroll, { passive: true });

/* ---------- Infobulle ---------- */
const tip = $("#tip");
function showTip(html, x, y) {
  tip.innerHTML = html; tip.classList.add("on");
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.min(innerWidth - w - 8, Math.max(8, x + 14))}px`;
  tip.style.top = `${Math.min(innerHeight - h - 8, Math.max(8, y - h - 12))}px`;
}
const hideTip = () => tip.classList.remove("on");

/* ---------- Composants ---------- */
function initials(n) {
  const w = n.replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w.slice(0, 3).map((x) => x[0]).join("") : n.slice(0, 3)).toUpperCase();
}
const hue = (n) => [...n].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const crest = (n, cls = "") => `<span class="crest ${cls}" style="--h:${hue(n)}" aria-hidden="true">${esc(initials(n))}</span>`;
const argmax = (p) => p.indexOf(Math.max(...p));
function pbar(p, opts = {}) {
  if (!p) return "";
  const k = opts.pick ?? argmax(p);
  return `<div class="pbar ${opts.lg ? "lg" : ""} ${opts.mute ? "mute" : ""}" role="img" aria-label="Domicile ${pct(p[0])}, nul ${pct(p[1])}, extérieur ${pct(p[2])}">${p.map((v, i) => `<i class="${"hda"[i]}${i === k ? " on" : ""}" data-g="${v}" style="flex-grow:${REDUCED ? v : 1}"></i>`).join("")}</div>`;
}
const plabels = (p, names) => `<div class="plabels">${p.map((v, i) => `<span class="${i === argmax(p) ? "on" : ""}">${esc(names[i])} <b class="tnum">${pct(v)}</b></span>`).join("")}</div>`;
function triple(p, names = ["Domicile", "Nul", "Extérieur"], sub = null) {
  const m = argmax(p);
  return `<div class="triple">${p.map((v, i) => `<div class="${"hda"[i]}${i === m ? " top" : ""}"><span>${esc(names[i])}</span><b class="tnum">${pct(v)}</b>${sub ? `<small>${sub[i]}</small>` : ""}</div>`).join("")}</div>`;
}
const skel = (n = 4, h = 84) => Array.from({ length: n }, () => `<div class="skel" style="min-height:${h}px"></div>`).join("");
const failure = (e) => `<div class="err" role="alert">${esc(e.message)}</div>`;
const seg = (id, opts, val, cls = "") => `<div class="seg ${cls}" id="${id}" role="tablist"><i class="thumb"></i>${opts.map((o) => `<button type="button" role="tab" data-v="${esc(o.v)}" aria-selected="${o.v === val}">${esc(o.label)}${o.n != null ? ` <span class="n">${o.n}</span>` : ""}</button>`).join("")}</div>`;
const NOTE = `<div class="note" role="note">${ICON.info}<div><b>Jeu responsable.</b> Les paris comportent des risques de perte : ne misez que ce que vous pouvez vous permettre de perdre. Probabilités estimées, sans aucune garantie de gain. Réservé aux majeurs.</div></div>`;
const head = (title, sub, side = "") => `<div class="head rise"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ""}</div>${side}</div>`;

function placeThumbs(scope = document) {
  $$(".seg", scope).forEach((s) => {
    const b = $('[aria-selected="true"]', s), t = $(".thumb", s);
    if (b && t) { t.style.width = `${b.offsetWidth}px`; t.style.transform = `translateX(${b.offsetLeft - 4}px)`; }
  });
}
addEventListener("resize", () => placeThumbs());
document.fonts && document.fonts.ready.then(() => placeThumbs());
function activate(scope) {
  const go = () => {
    $$(".pbar i[data-g]", scope).forEach((el) => (el.style.flexGrow = el.dataset.g));
    $$("[data-w]", scope).forEach((el) => (el.style.width = `${el.dataset.w}%`));
  };
  REDUCED ? go() : requestAnimationFrame(() => requestAnimationFrame(go));
  $$(".cnt", scope).forEach((el) => {
    const v = +el.dataset.v, d = +(el.dataset.d ?? 0), suf = el.dataset.suf ?? "";
    if (REDUCED) return;
    const t0 = performance.now();
    const tick = (t) => { const k = Math.min(1, (t - t0) / 900), e = 1 - Math.pow(1 - k, 4); el.textContent = fr(v * e, d) + suf; if (k < 1) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  placeThumbs(scope);
}
const cnt = (v, d = 0, suf = "") => `<span class="cnt tnum" data-v="${v}" data-d="${d}" data-suf="${suf}">${fr(v, d)}${suf}</span>`;

/* ---------- Cartes de match ---------- */
function statusChip(m) {
  if (m.status === "played") {
    if (m.hit === true) return `<span class="chip good">${ICON.check}Vu juste</span>`;
    if (m.hit === false) return `<span class="chip bad">${ICON.cross}Raté</span>`;
    return `<span class="chip">Sans pronostic</span>`;
  }
  if (m.status === "pending") return `<span class="chip live"><i class="dot"></i>Score à venir</span>`;
  if (m.signal) return `<span class="chip home">Écart avec le marché</span>`;
  if (m.flags.length) return `<span class="chip warn">Peu fiable</span>`;
  return "";
}
const names3 = (m) => [m.home, "Nul", m.away];
function card(m, i = 0) {
  const p = m.model, played = m.status === "played";
  const k = p ? argmax(p) : null;
  const team = (side) => {
    const name = side ? m.away : m.home, lose = played && (side ? m.score[1] < m.score[0] : m.score[0] < m.score[1]);
    const right = played ? `<span class="gl tnum">${m.score[side]}</span>` : p ? `<span class="pc tnum ${k === side * 2 ? "on" : ""}">${pct(p[side * 2])}</span>` : "";
    return `<div class="team ${lose ? "lose" : ""}">${crest(name)}<span class="nm">${esc(name)}</span>${right}</div>`;
  };
  let foot = "";
  if (played && p) foot = `<span>Pronostic <b>${esc(names3(m)[k])}</b> · ${pct(p[k])}</span>${m.market ? `<span>Marché <b>${esc(names3(m)[argmax(m.market)])}</b> · ${pct(Math.max(...m.market))}</span>` : ""}`;
  else if (!played && m.extras) foot = `<span>Score probable <b class="tnum">${esc(m.extras.top_scores[0].score.replace("-", "–"))}</b></span><span>+2,5 buts <b class="tnum">${pct(m.extras.over25)}</b></span><span>Les deux marquent <b class="tnum">${pct(m.extras.btts)}</b></span>`;
  else if (!p) foot = `<span>Aucune prévision disponible pour ce match.</span>`;
  return `<a class="card mcard rise" href="#/m/${m.kind}/${m.id}" style="--i:${Math.min(i, 10)}">
    <div class="mtop"><span class="when tnum">${played ? "Terminé" : hhmm(m.kickoff)}</span><span>·</span><span>${esc(lgName(m.league))}</span>${statusChip(m)}</div>
    <div class="teams">${team(0)}${team(1)}</div>
    ${p ? `<div>${pbar(p, { pick: played ? "HDA".indexOf(m.result) : k, mute: played })}${plabels(p, ["1", "N", "2"])}</div>` : ""}
    ${foot ? `<div class="mfoot">${foot}</div>` : ""}</a>`;
}
function feature(m) {
  const p = m.model, played = m.status === "played", k = p ? argmax(p) : 0, x = m.extras;
  const mid = played ? `<span class="big tnum">${m.score[0]}–${m.score[1]}</span><span>Terminé</span>` : `<span class="big tnum">${hhmm(m.kickoff)}</span><span>${esc(cap(shortDay(m.kickoff.slice(0, 10))))}</span>`;
  const right = played
    ? `<div class="kv"><span>Pronostic du modèle</span><b>${p ? `${esc(names3(m)[k])} · ${pct(p[k])}` : "—"}</b><span>Favori du marché</span><b>${m.market ? `${esc(names3(m)[argmax(m.market)])} · ${pct(Math.max(...m.market))}` : "—"}</b><span>Résultat</span><b>${esc(names3(m)["HDA".indexOf(m.result)])}</b></div>${statusChip(m) ? `<div>${statusChip(m)}</div>` : ""}`
    : `${x ? `<div class="stats3"><div class="stat"><span>Buts attendus</span><b class="tnum">${fr(x.xg[0], 1)} – ${fr(x.xg[1], 1)}</b></div><div class="stat"><span>+2,5 buts</span><b class="tnum">${pct(x.over25)}</b></div><div class="stat"><span>Les 2 marquent</span><b class="tnum">${pct(x.btts)}</b></div></div>
       <div><div class="eyebrow" style="margin-bottom:8px">Scores les plus probables</div><div class="scores">${x.top_scores.map((s) => `<div><b class="tnum">${esc(s.score.replace("-", "–"))}</b><span>${pct(s.p, 1)}</span></div>`).join("")}</div></div>` : ""}
       ${m.market ? `<div class="kv"><span>Marché sans marge</span><b class="tnum">${m.market.map((v) => Math.round(v * 100)).join(" · ")}</b></div>` : ""}`;
  return `<a class="card feature rise" href="#/m/${m.kind}/${m.id}" style="--i:1">
    <div class="fl"><div class="mtop"><span class="when">À la une</span><span>·</span><span>${esc(lgName(m.league))}</span>${played ? "" : statusChip(m)}</div>
      <div class="versus"><div class="side">${crest(m.home, "lg")}<b>${esc(m.home)}</b></div><div class="mid">${mid}</div><div class="side">${crest(m.away, "lg")}<b>${esc(m.away)}</b></div></div>
      ${p ? `<div>${pbar(p, { lg: true, pick: played ? "HDA".indexOf(m.result) : k, mute: played })}${plabels(p, names3(m))}</div>` : ""}</div>
    <div class="fr">${right}</div></a>`;
}
function byDay(items, desc = false) {
  const g = {};
  items.forEach((m) => (g[m.kickoff.slice(0, 10)] ||= []).push(m));
  return Object.entries(g).sort(([a], [b]) => (desc ? b.localeCompare(a) : a.localeCompare(b)));
}
const dayBlocks = (items, desc) => byDay(items, desc).map(([d, ms]) => `<div class="section-t rise"><h2>${esc(relDay(d))}</h2><span class="muted">${ms.length} match${ms.length > 1 ? "s" : ""}</span></div><div class="mgrid">${ms.map(card).join("")}</div>`).join("");

/* ---------- Vue : matchs (jour, résultats, prédictions) ---------- */
const TABS = [{ v: "jour", label: "Jour" }, { v: "resultats", label: "Résultats" }, { v: "predictions", label: "Prédictions" }];
async function controls(tab) {
  const lgs = await leagues();
  const pills = [{ v: "", label: "Toutes" }, ...lgs.map((l) => ({ v: l.league, label: lgName(l.league) }))];
  return `<div class="filters rise" style="--i:1">${seg("seg-tab", TABS, tab, "big")}<span class="spacer"></span>
    <div class="row" id="lg-pills" style="gap:6px">${pills.map((o) => `<button class="pill" type="button" data-v="${esc(o.v)}" aria-pressed="${o.v === state.league}">${esc(o.label)}</button>`).join("")}</div></div>`;
}
function wireControls(view) {
  $("#seg-tab").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    location.hash = b.dataset.v === "jour" ? "#/" : `#/${b.dataset.v}`;
  });
  $("#lg-pills").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    state.league = b.dataset.v; state.extraFrom = null;
    showView(view, true);
  });
}
function dayNav(day) {
  return `<div class="row" style="gap:6px"><button class="iconbtn" id="d-prev" type="button" aria-label="Jour précédent" style="background:var(--sunk)">${ICON.left}</button>
    ${day !== TODAY ? `<button class="ghost" id="d-today" type="button">Aujourd'hui</button>` : ""}
    <button class="iconbtn" id="d-next" type="button" aria-label="Jour suivant" style="background:var(--sunk)">${ICON.right}</button></div>`;
}
async function viewDay(app, tok, day) {
  const title = day === TODAY ? `Aujourd'hui <span class="soft">· ${esc(longDay(day))}</span>` : esc(cap(longDay(day)));
  app.innerHTML = `${head(title, "Chargement…", dayNav(day))}${await controls("jour")}<div class="stack">${skel(1, 280)}<div class="mgrid">${skel(4, 190)}</div></div>`;
  const wireNav = () => {
    $("#d-prev").onclick = () => (location.hash = `#/jour/${addDays(day, -1)}`);
    $("#d-next").onclick = () => (location.hash = `#/jour/${addDays(day, 1)}`);
    const t = $("#d-today"); if (t) t.onclick = () => (location.hash = "#/");
  };
  wireNav(); wireControls("matchs"); placeThumbs(app);
  const b = await board(day, day);
  if (tok.stale) return;
  const items = b.items, s = b.summary;
  const sub = items.length
    ? [s.upcoming && `${s.upcoming} à venir`, s.pending && `${s.pending} en attente du score`, s.played && `${s.played} terminé${s.played > 1 ? "s" : ""}`].filter(Boolean).join(" · ") + (s.judged ? ` · ${s.model_hits} pronostic${s.model_hits > 1 ? "s" : ""} juste${s.model_hits > 1 ? "s" : ""} sur ${s.judged}` : "")
    : "Aucun match au programme de ce jour.";
  let body = "";
  if (items.length) {
    const withP = items.filter((m) => m.model);
    const top = items.find((m) => m.status !== "played" && m.model) ? items.filter((m) => m.status !== "played" && m.model).sort((a, c) => Math.max(...c.model) - Math.max(...a.model))[0] : withP[0] || items[0];
    const rest = items.filter((m) => m !== top);
    body = `${feature(top)}${rest.length ? `<div class="section-t rise"><h2>Tous les matchs</h2><span class="muted">${items.length} au total</span></div><div class="mgrid">${rest.map(card).join("")}</div>` : ""}`;
  } else {
    const [prev, next] = await Promise.all([b.prev_day ? board(b.prev_day, b.prev_day) : null, b.next_day ? board(b.next_day, b.next_day) : null]);
    if (tok.stale) return;
    body = `<div class="card empty-day rise"><div class="ic">${ICON.cal}</div><div><h3>Pas de match ${day === TODAY ? "aujourd'hui" : "ce jour-là"}</h3><p class="muted" style="margin:4px 0 0">${next ? `Prochaine journée : ${esc(longDay(b.next_day))}.` : "La source n'annonce pas encore les prochains matchs : ils apparaissent quelques jours avant la journée."}</p></div>
      ${next ? `<a class="cta" href="#/jour/${b.next_day}">Voir la prochaine journée</a>` : `<a class="cta" href="#/estimer">Estimer un match</a>`}</div>
      ${next && next.items.length ? `<div class="section-t rise"><h2>Prochaine journée · ${esc(longDay(b.next_day))}</h2><a class="muted" href="#/predictions">Toutes les prédictions →</a></div><div class="mgrid">${next.items.map(card).join("")}</div>` : ""}
      ${prev && prev.items.length ? `<div class="section-t rise"><h2>Dernière journée · ${esc(longDay(b.prev_day))}</h2><a class="muted" href="#/resultats">Tous les résultats →</a></div><div class="mgrid">${prev.items.map(card).join("")}</div>` : ""}`;
  }
  $(".head p", app).textContent = sub;
  $(".stack", app).outerHTML = `<div>${body}</div>`;
  app.insertAdjacentHTML("beforeend", NOTE);
  activate(app);
}

function summaryCard(s) {
  if (!s.judged) return "";
  const mr = s.model_hits / s.judged, kr = s.both ? s.market_hits / s.both : null, km = s.both ? s.model_hits_both / s.both : null;
  const verdict = kr == null ? "" : km > kr ? "Le modèle a mieux visé que le marché sur cette période." : km < kr ? "Le favori du marché a été plus souvent le bon choix." : "Modèle et marché font jeu égal sur cette période.";
  return `<section class="card score-sum rise" style="--i:2">
    <div><span class="k">Pronostics justes · modèle</span><span class="v tnum">${cnt(mr * 100, 0, " %")}<small>${s.model_hits} sur ${s.judged}</small></span><div class="meter"><i data-w="${mr * 100}" style="width:0"></i></div></div>
    <div><span class="k">Favori du marché</span><span class="v tnum">${kr == null ? "—" : `${cnt(kr * 100, 0, " %")}<small>${s.market_hits} sur ${s.both}</small>`}</span><div class="meter m"><i data-w="${(kr ?? 0) * 100}" style="width:0"></i></div></div>
    <div><span class="k">Lecture</span><span style="font-weight:550;font-size:15.5px;line-height:1.4">${verdict}</span><span class="muted">« Juste » : l'issue la plus probable selon le modèle est bien arrivée. Un taux autour de 50 % est normal en football.</span></div></section>`;
}
async function viewResults(app, tok) {
  app.innerHTML = `${head("Résultats", "Les derniers matchs joués, avec ce que le modèle avait prévu avant le coup d'envoi.")}${await controls("resultats")}<div id="res">${skel(1, 130)}<div class="mgrid" style="margin-top:14px">${skel(4, 190)}</div></div>`;
  wireControls("matchs"); placeThumbs(app);
  let to = TODAY, from = state.extraFrom || addDays(TODAY, -13);
  let b = await board(from, to);
  if (!b.items.some((m) => m.status !== "upcoming") && b.prev_day) {      // trêve : on remonte à la dernière période jouée
    to = b.prev_day; from = addDays(to, -13); b = await board(from, to);
  }
  if (tok.stale) return;
  const items = b.items.filter((m) => m.status !== "upcoming");
  const s = b.summary;
  $("#res").innerHTML = items.length
    ? `${summaryCard(s)}${dayBlocks(items, true)}<div class="row" style="justify-content:center;margin-top:26px"><button class="ghost" id="more" type="button">Remonter de deux semaines</button><span class="muted">Depuis le ${esc(longDay(from))}</span></div>`
    : `<div class="card empty rise">Aucun résultat sur cette période.</div>`;
  app.insertAdjacentHTML("beforeend", `<p class="muted" style="margin:22px 2px 0">Origine des pronostics : <b>prévision figée</b> (enregistrée avant le match), <b>rejeu à la date</b> (backtest sans fuite de données) ou <b>recalcul a posteriori</b> (calculé après coup avec les seuls résultats connus avant la semaine du match). La fiche de chaque match l'indique.</p>${NOTE}`);
  activate(app);
  const more = $("#more");
  if (more) more.onclick = () => { state.extraFrom = addDays(from, -14); if (dayDate(TODAY) - dayDate(state.extraFrom) > 60 * 864e5) state.extraFrom = addDays(TODAY, -60); showView("matchs", true); };
}
async function viewPredictions(app, tok) {
  app.innerHTML = `${head("Prédictions", "Les prochains matchs. Chaque prévision est datée et figée avant le coup d'envoi, puis jugée sur le résultat réel.")}${await controls("predictions")}<div id="pred"><div class="mgrid">${skel(6, 200)}</div></div>`;
  wireControls("matchs"); placeThumbs(app);
  const b = await board(TODAY, addDays(TODAY, 21));
  if (tok.stale) return;
  const items = b.items.filter((m) => m.status !== "played");
  const sig = items.filter((m) => m.signal).length;
  $("#pred").innerHTML = items.length
    ? `${sig ? `<p class="muted rise" style="margin:-4px 2px 6px">${sig} match${sig > 1 ? "s" : ""} où le modèle s'écarte nettement du marché : à examiner, pas à suivre aveuglément.</p>` : ""}${dayBlocks(items)}`
    : `<div class="card empty-day rise"><div class="ic">${ICON.cal}</div><div><h3>Aucun match annoncé pour l'instant</h3><p class="muted" style="margin:4px 0 0">La source publie les rencontres quelques jours avant chaque journée. Les prévisions se calculent automatiquement à chaque mise à jour (<code>python -m probafoot refresh</code>).</p></div><a class="cta" href="#/estimer">Estimer un match</a></div>`;
  app.insertAdjacentHTML("beforeend", `<p class="muted" style="margin:22px 2px 0">Les pourcentages sont ceux du modèle Dixon-Coles. Il reste en dessous du marché lors des backtests : un écart avec les cotes est un désaccord à surveiller, pas un conseil de pari. <a href="#/cotes" style="text-decoration:underline">Cotes multi-bookmakers captées</a></p>${NOTE}`);
  activate(app);
}

/* ---------- Feuille : fiche d'un match ---------- */
const sheet = $("#sheet"), sheetBody = $("#sheet-body");
let sheetTok = 0;
function oddsTable(all) {
  const rows = Object.entries(all || {}).sort(([k]) => (k === "pre" ? -1 : 1)).flatMap(([kind, books]) => Object.entries(books).map(([bk, o]) => `<tr><td>${kind === "pre" ? "Avant match" : "Clôture"}</td><td>${esc(bk)}</td>${o.map((v) => `<td class="n">${fr(v, 2)}</td>`).join("")}</tr>`)).join("");
  return rows ? `<div class="scroll"><table class="t"><thead><tr><th>Moment</th><th>Bookmaker</th><th class="n">1</th><th class="n">N</th><th class="n">2</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="muted" style="margin:0">Aucune cote enregistrée.</p>`;
}
async function openSheet(kind, id) {
  const tok = ++sheetTok;
  if (sheet.hidden) { sheet.hidden = false; document.body.classList.add("lock"); requestAnimationFrame(() => requestAnimationFrame(() => sheet.classList.add("open"))); }
  sheetBody.innerHTML = `<div class="stack">${skel(1, 220)}${skel(2, 110)}</div>`;
  $("#sheet-x").focus({ preventScroll: true });
  try {
    const m = await api(`/v1/fixtures/${kind}/${id}`);
    if (tok !== sheetTok) return;
    const played = m.status === "played", p = m.model, N = names3(m), x = m.extras;
    const real = played ? "HDA".indexOf(m.result) : null, k = p ? argmax(p) : null;
    const when = `${esc(cap(longDay(m.kickoff.slice(0, 10))))} · ${hhmm(m.kickoff)}`;
    const mid = played ? `<span class="big tnum">${m.score[0]}–${m.score[1]}</span><span>Terminé</span>` : `<span class="big tnum">${hhmm(m.kickoff)}</span><span>${m.status === "pending" ? "Score à venir" : esc(cap(shortDay(m.kickoff.slice(0, 10))))}</span>`;
    const verdict = played && p ? (m.hit
      ? `<span class="chip good">${ICON.check}Vu juste</span> Le modèle donnait <b>${esc(N[k])}</b> à ${pct(p[k])}, et c'est arrivé.`
      : `<span class="chip bad">${ICON.cross}Raté</span> Le modèle donnait <b>${esc(N[k])}</b> à ${pct(p[k])} ; le résultat réel (${esc(N[real])}) était estimé à ${pct(p[real])}.`) : "";
    const src = m.source ? SOURCE[m.source] : null;
    const bars = [["Modèle", p], ["Marché sans marge", m.market], ["Elo", m.elo]].filter(([, v]) => v).map(([n, v]) => `<div><div class="lbl"><span>${n}</span><b class="tnum">${v.map((q) => Math.round(q * 100)).join(" · ")}</b></div>${pbar(v, { pick: played ? real : argmax(v), mute: played })}</div>`).join("");
    sheetBody.innerHTML = `
      <section class="card hero-match rise"><div class="meta">${esc(lgName(m.league))} · ${when}</div>
        <div class="versus"><div class="side">${crest(m.home, "lg")}<b id="sheet-title">${esc(m.home)}</b></div><div class="mid">${mid}</div><div class="side">${crest(m.away, "lg")}<b>${esc(m.away)}</b></div></div>
        ${verdict ? `<p style="margin:0;text-align:center;color:var(--ink-2)">${verdict}</p>` : ""}</section>
      ${p ? `<section class="card pad rise" style="--i:1;display:grid;gap:16px"><div class="row" style="justify-content:space-between"><h3>Probabilités du modèle</h3>${src ? `<span class="chip" title="${esc(src[1])}">${esc(src[0])}</span>` : ""}</div>
        ${triple(p, N, m.market ? m.market.map((v) => `Marché ${pct(v)}`) : null)}
        <div class="cmp">${bars}</div>
        <p class="muted" style="margin:0">${src ? esc(src[1]) : ""}${m.as_of ? ` Figée le ${esc(stamp(m.as_of))}.` : ""}</p>
        ${m.signal ? `<div class="row"><span class="chip home">Écart avec le marché</span><span class="muted">${esc(N[m.signal.sel])} à ${fr(m.signal.odds, 2)} · valeur espérée ${sgn(m.signal.ev, 0)}${m.signal.win != null ? ` · ${m.signal.win ? "gagnant" : "perdant"}` : ""}</span></div>` : ""}
        ${m.flags.length ? `<span class="chip warn">Équipe sans historique récent : prévision peu fiable</span>` : ""}</section>`
        : `<section class="card pad rise"><p style="margin:0;color:var(--ink-2)">Aucune prévision du modèle pour ce match (équipe sans historique suffisant).</p></section>`}
      ${x ? `<section class="card pad rise" style="--i:2;display:grid;gap:16px"><h3>Buts et scores</h3>
        <div class="stats3"><div class="stat"><span>Buts attendus</span><b class="tnum">${fr(x.xg[0], 1)} – ${fr(x.xg[1], 1)}</b></div><div class="stat"><span>+2,5 buts</span><b class="tnum">${pct(x.over25)}</b></div><div class="stat"><span>Les 2 marquent</span><b class="tnum">${pct(x.btts)}</b></div></div>
        <div class="scores">${x.top_scores.map((s) => `<div><b class="tnum">${esc(s.score.replace("-", "–"))}</b><span>${pct(s.p, 1)}</span></div>`).join("")}</div>
        <p class="muted" style="margin:0">Modèle Dixon-Coles à jour, sans compositions ni blessures. Cote juste d'un score = 1 / probabilité.</p></section>` : ""}
      <div class="cols-2">
        <section class="card pad rise" style="--i:3"><h3 style="margin-bottom:8px">Cotes enregistrées</h3>${oddsTable(m.all_odds)}</section>
        ${m.history && m.history.length ? `<section class="card pad rise" style="--i:4"><h3 style="margin-bottom:14px">Prévisions figées</h3><ul class="timeline">${m.history.map((h) => `<li><b class="tnum">${h.p.map((v) => Math.round(v * 100)).join(" · ")}</b><div class="muted tnum">${esc(stamp(h.as_of))}</div></li>`).join("")}</ul><p class="muted" style="margin:12px 0 0">Une ligne est ajoutée à chaque changement ; aucune n'est jamais modifiée.</p></section>`
          : `<section class="card pad rise" style="--i:4"><h3 style="margin-bottom:8px">Comment lire</h3><p class="muted" style="margin:0">Domicile · nul · extérieur, en pourcentages. Le marché est le prix des bookmakers sans leur marge : c'est la référence la plus difficile à battre.</p></section>`}
      </div>${NOTE}`;
    activate(sheetBody);
  } catch (e) { if (tok === sheetTok) sheetBody.innerHTML = failure(e); }
}
function closeSheet() {
  if (sheet.hidden) return;
  sheetTok++; sheet.classList.remove("open"); document.body.classList.remove("lock");
  setTimeout(() => { if (!sheet.classList.contains("open")) sheet.hidden = true; }, REDUCED ? 0 : 520);
}
function dismissSheet() { history.replaceState(null, "", state.back); render(); }
$("#sheet-x").addEventListener("click", dismissSheet);
$("#sheet-bg").addEventListener("click", dismissSheet);
addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.hidden) dismissSheet(); });

/* ---------- Vue : performance ---------- */
function cumulativeChart(rows) {
  const W = 640, H = 320, L = 50, R = 16, T = 16, B = 34;
  const vals = rows.flatMap((r) => [r.market, r.dc]);
  let lo = Math.min(...vals), hi = Math.max(...vals); const padv = (hi - lo) * .18 || .01; lo -= padv; hi += padv;
  const x = (i) => L + (i / (rows.length - 1)) * (W - L - R), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (k) => rows.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(r[k]).toFixed(1)}`).join("");
  const gap = `${line("dc")}${rows.map((r, i) => `L${x(rows.length - 1 - i).toFixed(1)},${y(rows[rows.length - 1 - i].market).toFixed(1)}`).join("")}Z`;
  const ticks = [lo + padv, (lo + hi) / 2, hi - padv], last = rows.length - 1;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Log-loss cumulée moyenne : marché contre modèle" style="width:100%;height:auto">
    ${ticks.map((t) => `<line class="grid-l" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${fr(t, 3)}</text>`).join("")}
    <text x="${L}" y="${H - 10}">${rows[0].date}</text><text x="${W - R}" y="${H - 10}" text-anchor="end">${rows[last].date}</text>
    <path d="${gap}" fill="var(--away)" opacity=".12"/>
    <path d="${line("market")}" fill="none" stroke="var(--home)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="${line("dc")}" fill="none" stroke="var(--away)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(last)}" cy="${y(rows[last].market)}" r="4.5" fill="var(--home)" stroke="var(--surface)" stroke-width="2.5"/><circle cx="${x(last)}" cy="${y(rows[last].dc)}" r="4.5" fill="var(--away)" stroke="var(--surface)" stroke-width="2.5"/>
    <text x="${x(last) - 10}" y="${y(rows[last].market) + 20}" text-anchor="end" style="fill:var(--home);font-weight:600">Marché</text>
    <text x="${x(last) - 10}" y="${y(rows[last].dc) - 12}" text-anchor="end" style="fill:var(--away);font-weight:600">Modèle</text>
    <line id="xh" class="axis" y1="${T}" y2="${H - B}" style="display:none"/><rect id="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/></svg>`;
}
function wireCumulative(scope, rows) {
  const svg = $(".chart", scope), hit = svg && $("#hit", svg), xh = svg && $("#xh", svg);
  if (!hit) return;
  const W = 640, L = 50, R = 16;
  hit.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(rows.length - 1, Math.round(((px - L) / (W - L - R)) * (rows.length - 1))));
    const xx = L + (i / (rows.length - 1)) * (W - L - R);
    xh.setAttribute("x1", xx); xh.setAttribute("x2", xx); xh.style.display = "";
    const q = rows[i];
    showTip(`<b>${q.date} · ${q.n} matchs</b>Marché ${fr(q.market, 4)}<br>Modèle ${fr(q.dc, 4)}<br>Écart ${q.dc - q.market >= 0 ? "+" : "−"}${fr(Math.abs(q.dc - q.market), 4)}`, e.clientX, e.clientY);
  });
  hit.addEventListener("pointerleave", () => { xh.style.display = "none"; hideTip(); });
}
function calibrationChart(rows) {
  const S = 340, L = 44, B = 40, T = 12, R = 14;
  const x = (v) => L + v * (S - L - R), y = (v) => S - B - v * (S - B - T), maxN = Math.max(...rows.map((r) => r.n));
  return `<svg class="chart" viewBox="0 0 ${S} ${S}" role="img" aria-label="Calibration : fréquence observée selon la probabilité annoncée" style="width:100%;max-width:400px;height:auto;display:block;margin:0 auto">
    ${[0, .25, .5, .75, 1].map((t) => `<line class="grid-l" x1="${x(0)}" x2="${x(1)}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${t * 100}%</text><text x="${x(t)}" y="${S - B + 18}" text-anchor="middle">${t * 100}%</text>`).join("")}
    <line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" stroke="var(--ink-3)" stroke-dasharray="4 6" opacity=".6"/>
    <path d="${rows.map((r, i) => `${i ? "L" : "M"}${x(r.p_mean).toFixed(1)},${y(r.freq).toFixed(1)}`).join("")}" fill="none" stroke="var(--away)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    ${rows.map((r, i) => `<circle data-i="${i}" cx="${x(r.p_mean)}" cy="${y(r.freq)}" r="${4 + 5 * Math.sqrt(r.n / maxN)}" fill="var(--away)" stroke="var(--surface)" stroke-width="2.5"/>`).join("")}
    <text x="${(L + S - R) / 2}" y="${S - 6}" text-anchor="middle">Probabilité annoncée</text><text transform="rotate(-90)" x="${-(S - B + T) / 2}" y="12" text-anchor="middle">Fréquence observée</text></svg>`;
}
function wireCalibration(scope, rows) {
  $$("circle[data-i]", scope).forEach((c) => {
    const r = rows[+c.dataset.i];
    c.addEventListener("pointermove", (e) => showTip(`<b>Annoncé ${pct(r.p_mean, 1)}</b>Observé ${pct(r.freq, 1)}<br>${r.n} prévisions`, e.clientX, e.clientY));
    c.addEventListener("pointerleave", hideTip);
  });
}
async function viewPerformance(app, tok) {
  app.innerHTML = `${head("Performance", "Chargement…")}<div class="stack">${skel(3, 110)}</div>`;
  const lgs = await leagues();
  const p = await api(`/v1/performance?league=${state.perfLeague}`);
  if (tok.stale) return;
  p.cumulative = p.cumulative.filter((r) => r.n >= 60);
  const dc = p.models.dc, mk = p.models.market, vs = p.paired.dc_vs_market, bad = vs && vs.verdict === "moins bon";
  const headline = bad ? "Le modèle ne bat pas encore le marché." : vs && vs.verdict === "meilleur" ? "Le modèle devance le marché." : "Le modèle est au niveau du marché.";
  app.innerHTML = `${head(headline, `Mesuré sur ${cnt(p.n)} matchs jamais vus (saisons ${p.seasons.map((s) => `${s.slice(0, 2)}/${s.slice(2)}`).join(", ")}), contre les cotes de clôture : la référence la plus difficile à battre.`)}
    <div class="filters rise" style="--i:1">${seg("seg-league", lgs.map((l) => ({ v: l.league, label: lgName(l.league) })), state.perfLeague, "big")}<span class="spacer"></span><span class="muted">Backtest ${esc(p.run_id)}</span></div>
    <div class="grid">
      <div class="card pad kpi rise" style="--i:2"><div class="eyebrow">Log-loss du marché</div><b>${cnt(mk.log_loss, 4)}</b><span class="muted">Plus bas = mieux</span></div>
      <div class="card pad kpi rise" style="--i:3"><div class="eyebrow">Log-loss du modèle</div><b class="${bad ? "neg" : "pos"}">${cnt(dc.log_loss, 4)}</b><span class="muted">Écart ${vs ? (vs.mean >= 0 ? "+" : "−") + fr(Math.abs(vs.mean), 4) : "n/d"}${vs ? ` [${fr(vs.lo, 4)} ; ${fr(vs.hi, 4)}]` : ""}</span></div>
      <div class="card pad kpi rise" style="--i:4"><div class="eyebrow">Calibration (ECE)</div><b>${cnt(dc.ece * 100, 2, " %")}</b><span class="muted">Écart moyen annoncé / observé</span></div>
      ${p.bets ? `<div class="card pad kpi rise" style="--i:5"><div class="eyebrow">CLV moyen simulé</div><b class="${p.bets.clv < 0 ? "neg" : "pos"}">${sgn(p.bets.clv, 2)}</b><span class="muted">${p.bets.n} paris · ROI ${sgn(p.bets.roi, 1)}</span></div>` : ""}
    </div>
    ${p.paired.anchor_vs_market_pre ? (() => { const v = p.paired.anchor_vs_market_pre, th = p.anchor && p.anchor.theta; return `<section class="card pad rise" style="margin-top:14px;--i:5"><div class="eyebrow">Modèle ancré sur le marché</div>
      <div class="verdict">${v.verdict === "meilleur" ? "La correction améliore le prix du marché." : v.verdict === "moins bon" ? "La correction dégrade légèrement le prix du marché." : "La correction ne change rien de mesurable."}</div>
      <p class="lead">On part des cotes avant match et on y ajoute ce que le modèle statistique apporte. Écart de log-loss face aux cotes avant match : <b class="tnum">${v.mean >= 0 ? "+" : "−"}${fr(Math.abs(v.mean), 4)}</b> [${fr(v.lo, 4)} ; ${fr(v.hi, 4)}]. ${v.verdict === "meilleur" ? "" : "Tant que l'écart n'est pas entièrement négatif, le prix du marché reste la meilleure estimation et l'ancrage n'est pas activé."}</p>
      ${th ? `<p class="muted" style="margin:10px 0 0">Poids appris : marché ${fr(th[0], 2)}, modèle ${fr(th[1], 2)} (marché pur = 1 et 0).</p>` : ""}</section>`; })() : ""}
    <div class="cols-2" style="margin-top:14px">
      <section class="card pad rise" style="--i:6"><h3>Log-loss cumulée moyenne</h3><p class="muted" style="margin:4px 0 12px">Plus la ligne est basse, meilleures sont les probabilités. La zone colorée est l'écart à combler.</p>${p.cumulative.length > 1 ? cumulativeChart(p.cumulative) : `<div class="empty">Pas assez de matchs.</div>`}</section>
      <section class="card pad rise" style="--i:7"><h3>Calibration du modèle</h3><p class="muted" style="margin:4px 0 12px">Quand le modèle annonce 60 %, l'événement doit arriver environ 6 fois sur 10 : les points suivent la diagonale.</p>${calibrationChart(p.calibration)}
        <details style="margin-top:12px"><summary>Voir en tableau</summary><div class="scroll"><table class="t"><thead><tr><th>Tranche</th><th class="n">n</th><th class="n">Annoncé</th><th class="n">Observé</th></tr></thead><tbody>
        ${p.calibration.map((r) => `<tr><td>${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)} %</td><td class="n">${r.n}</td><td class="n">${pct(r.p_mean, 1)}</td><td class="n">${pct(r.freq, 1)}</td></tr>`).join("")}</tbody></table></div></details></section>
    </div>
    <section class="card pad rise" style="margin-top:14px;--i:8"><h3 style="margin-bottom:8px">Tous les modèles</h3><div class="scroll"><table class="t"><thead><tr><th>Modèle</th><th class="n">Log-loss</th><th class="n">RPS</th><th class="n">Brier</th><th class="n">ECE</th><th>Face au marché</th></tr></thead><tbody>
      ${Object.entries(p.models).map(([k, s]) => { const v = p.paired[`${k}_vs_market`]; return `<tr><td><b>${esc(MODEL[k] || k)}</b></td><td class="n">${fr(s.log_loss, 4)}</td><td class="n">${fr(s.rps, 4)}</td><td class="n">${fr(s.brier, 4)}</td><td class="n">${fr(s.ece, 4)}</td><td>${k === "market" ? `<span class="chip">Référence</span>` : v ? `<span class="chip ${v.verdict === "meilleur" ? "good" : v.verdict === "moins bon" ? "bad" : "warn"}">${cap(v.verdict)}</span>` : ""}</td></tr>`; }).join("")}</tbody></table></div>
      <p class="muted" style="margin:10px 0 0">Un ROI mesuré sur quelques centaines de paris n'a aucune valeur probante : seuls la log-loss, la calibration et le CLV permettent de juger tôt.</p></section>${NOTE}`;
  activate(app);
  if (p.cumulative.length > 1) wireCumulative(app, p.cumulative);
  wireCalibration(app, p.calibration);
  $("#seg-league").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; state.perfLeague = b.dataset.v; $$("button", $("#seg-league")).forEach((x) => x.setAttribute("aria-selected", x === b)); placeThumbs(app); setTimeout(() => showView("performance", true), 260); });
}

/* ---------- Vue : cotes captées (The Odds API) ---------- */
async function viewCaptured(app, tok) {
  app.innerHTML = `${head("Cotes captées", "Chargement…")}<div class="stack">${skel(3, 150)}</div>`;
  const [up, st] = await Promise.all([api("/v1/odds/upcoming?limit=40"), api("/v1/capture/status")]);
  if (tok.stale) return;
  const last = st.leagues.map((l) => l.captured_at).sort().pop();
  const rem = st.leagues.map((l) => l.remaining).filter((x) => x != null).pop();
  if (!up.items.length) {
    app.innerHTML = `${head("Cotes captées", "Historique horodaté des cotes de plusieurs bookmakers. Aucune cote captée pour l'instant.")}
      <section class="card pad rise"><h3>Démarrer la capture</h3><p class="lead">Cet historique ne se rattrape pas : plus tôt la capture démarre, plus les futurs backtests seront fiables.</p>
      <ol class="muted" style="font-size:15px;line-height:1.9;margin:12px 0"><li>Créez une clé gratuite sur the-odds-api.com.</li><li>Définissez la variable d'environnement <code>ODDS_API_KEY</code>.</li><li>Lancez <code>python -m probafoot capture</code>, ou le service Docker <code>capture</code>.</li></ol>
      <p class="muted" style="margin:0">${st.ticks} cotes en base · ${st.fixtures} matchs suivis.</p></section>${NOTE}`;
    activate(app); return;
  }
  app.innerHTML = `${head("Cotes captées", `${up.items.length} matchs avec des cotes captées. Le juste prix est la moyenne des bookmakers, marge retirée.`)}
    <p class="muted rise" style="margin:-10px 2px 16px">Dernière capture : ${esc((last || "").replace("T", " "))} UTC${rem != null ? ` · crédits API restants : ${rem}` : ""}${st.unresolved_fixtures ? ` · ${st.unresolved_fixtures} match(s) à rapprocher à la main` : ""}</p>
    <div class="stack">${up.items.map((m, i) => {
      const N = [m.home, "Nul", m.away];
      const sub = m.fair.map((_, k) => `Meilleure cote ${fr(m.best[k].odds, 2)} · ${esc(m.best[k].bookmaker)}${m.ev ? ` · EV ${sgn(m.ev[k], 0)}` : ""}`);
      const mv = m.move ? m.move.map((x, k) => `${["1", "N", "2"][k]} ${x >= 0 ? "+" : "−"}${fr(Math.abs(x) * 100, 1)} pt`).join(" · ") : "";
      return `<section class="card pad rise" style="--i:${Math.min(i, 8)};display:grid;gap:14px">
        <div class="mtop"><span class="when">${esc(lgName(m.league))}</span><span>·</span><span>${esc(cap(ukDate(m.commence.slice(0, 16)).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })))}</span><span class="chip">${m.n_books} bookmaker${m.n_books > 1 ? "s" : ""}</span></div>
        <h3 style="font-size:20px">${esc(m.home)} <span class="muted">contre</span> ${esc(m.away)}</h3>
        ${triple(m.fair, N, sub)}
        <p class="muted" style="margin:0">${m.model ? `Modèle : ${m.model.map((v) => pct(v)).join(" · ")}. ` : `Pas d'estimation du modèle : noms d'équipes à rapprocher. `}${mv ? `Mouvement depuis l'ouverture : ${mv}.` : "Première capture : pas encore de mouvement."}</p></section>`;
    }).join("")}</div>${NOTE}`;
  activate(app);
}

/* ---------- Vue : suivi en conditions réelles ---------- */
async function viewTracking(app, tok) {
  app.innerHTML = `${head("Suivi", "Chargement…")}<div class="stack">${skel(3, 120)}</div>`;
  const t = await api(`/v1/tracking`);
  if (tok.stale) return;
  const g = t.gate, m = t.models, pr = t.paired.dc_vs_market_pre, pc = t.paired.dc_vs_market_close;
  const bar = (v, max) => `<div class="meter" style="margin-top:10px"><i data-w="${Math.min(100, (v / max) * 100)}" style="width:0"></i></div>`;
  const early = t.n_settled < 100;
  app.innerHTML = `${head("Suivi", "Les prévisions sont figées avant chaque match, puis jugées sur le résultat réel. C'est le test que le backtest ne peut pas remplacer.")}
    <div class="grid">
      <section class="card pad kpi rise" style="--i:1"><div class="eyebrow">Matchs jugés</div><b>${cnt(t.n_settled)}</b><span class="muted">${t.n_pending} en attente de résultat</span></section>
      <section class="card pad kpi rise" style="--i:2"><div class="eyebrow">Jours de suivi</div><b>${cnt(g.days)}<span class="muted" style="font-size:.45em;letter-spacing:0"> / ${g.days_needed}</span></b>${bar(g.days, g.days_needed)}</section>
      <section class="card pad kpi rise" style="--i:3"><div class="eyebrow">Échantillon</div><b>${cnt(g.matches)}<span class="muted" style="font-size:.45em;letter-spacing:0"> / ${g.matches_needed}</span></b>${bar(g.matches, g.matches_needed)}</section>
    </div>
    <section class="card pad rise" style="margin-top:14px;--i:4"><div class="eyebrow">Porte « argent réel »</div>
      <div class="verdict">${g.reached ? "Seuils de suivi atteints : vérifier les résultats ci-dessous." : "Pas encore : ni les 3 mois, ni un échantillon suffisant."}</div>
      <p class="lead">On ne mise de l'argent réel qu'après au moins ${g.days_needed} jours de suivi, ${g.matches_needed} matchs jugés, et un CLV moyen positif et stable. ${t.first_forecast ? `Premier suivi : ${esc(longDay(t.first_forecast.slice(0, 10)))}.` : "Le suivi n'a pas encore commencé."}</p></section>
    ${t.n_settled ? `<div class="cols-2" style="margin-top:14px">
      <section class="card pad rise" style="--i:5"><h3 style="margin-bottom:6px">Qualité des probabilités</h3>
        <div class="scroll"><table class="t"><thead><tr><th>Modèle</th><th class="n">n</th><th class="n">Log-loss</th><th class="n">RPS</th></tr></thead><tbody>
        ${Object.entries(m).map(([k, v]) => `<tr><td><b>${esc({ dc: "Modèle (Dixon-Coles)", elo: "Elo", market_pre: "Marché avant match", market_close: "Marché à la clôture" }[k] || k)}</b></td><td class="n">${v.n}</td><td class="n">${fr(v.log_loss, 4)}</td><td class="n">${fr(v.rps, 4)}</td></tr>`).join("")}</tbody></table></div>
        <p class="muted" style="margin:10px 0 0">Plus bas = mieux. Le marché à la clôture dépend des cotes enregistrées après le match.</p></section>
      <section class="card pad rise" style="--i:6"><h3 style="margin-bottom:10px">Face au marché</h3>
        ${[["Marché avant match", pr], ["Marché à la clôture", pc]].map(([n, v]) => v ? `<p style="margin:0 0 10px"><b>${n}</b> : ${v.mean >= 0 ? "+" : "−"}${fr(Math.abs(v.mean), 4)} [${fr(v.lo, 4)} ; ${fr(v.hi, 4)}] → <span class="chip ${v.verdict === "meilleur" ? "good" : v.verdict === "moins bon" ? "bad" : "warn"}">${v.verdict}</span> <span class="muted">(${v.n} matchs)</span></p>` : "").join("") || `<p class="muted" style="margin:0">Pas encore assez de matchs jugés (20 minimum) pour comparer.</p>`}
        ${t.bets ? `<p style="margin:12px 0 0"><b>Signaux simulés</b> : ${t.bets.n} paris, ROI ${sgn(t.bets.roi, 1)} [${sgn(t.bets.roi_lo, 0)} ; ${sgn(t.bets.roi_hi, 0)}]${t.bets.clv != null ? `, CLV moyen ${sgn(t.bets.clv, 2)}` : ""}.</p>` : ""}
        ${early ? `<p class="muted" style="margin:12px 0 0"><b>Trop tôt pour conclure.</b> Sous quelques centaines de matchs, ces écarts peuvent être dus au hasard.</p>` : ""}</section></div>
      <section class="card pad rise" style="margin-top:14px;--i:7"><h3 style="margin-bottom:8px">Derniers matchs jugés</h3><div class="scroll"><table class="t"><thead><tr><th>Date</th><th>Match</th><th class="n">Score</th><th class="n">Modèle 1 · N · 2</th><th class="n">Marché 1 · N · 2</th></tr></thead><tbody>
        ${t.recent.map((r) => `<tr><td>${esc(shortDay(r.kickoff.slice(0, 10)))}</td><td>${esc(r.home)} – ${esc(r.away)}${r.signal ? ` <span class="chip home">écart</span>` : ""}</td><td class="n">${r.hg}–${r.ag}</td><td class="n">${r.model.map((v) => Math.round(v * 100)).join(" · ")}</td><td class="n">${r.market.map((v) => Math.round(v * 100)).join(" · ")}</td></tr>`).join("")}</tbody></table></div></section>`
    : `<section class="card pad rise" style="margin-top:14px;--i:5"><p style="margin:0;color:var(--ink-2)">Aucun match jugé pour l'instant. Les premiers résultats apparaîtront après les prochains matchs prévus (onglet Prédictions).</p></section>`}${NOTE}`;
  activate(app);
}

/* ---------- Vue : estimer ---------- */
async function viewPredict(app, tok) {
  const lgs = await leagues();
  if (tok.stale) return;
  const lg0 = state.league || state.perfLeague;
  app.innerHTML = `${head("Estimer un match", "Choisissez deux équipes. Modèle Dixon-Coles entraîné sur les quatre dernières années, sans compositions ni blessures.")}
    <section class="card pad rise" style="--i:1"><div class="row" style="gap:10px">
      <select class="pick" id="lg" aria-label="Championnat">${lgs.map((l) => `<option value="${esc(l.league)}" ${l.league === lg0 ? "selected" : ""}>${esc(lgName(l.league))}</option>`).join("")}</select>
      <select class="pick" id="home" aria-label="Équipe à domicile"><option value="">Domicile…</option></select>
      <span class="muted">contre</span>
      <select class="pick" id="away" aria-label="Équipe à l'extérieur"><option value="">Extérieur…</option></select>
      <button class="cta" id="go" type="button" disabled>Estimer</button></div></section>
    <div id="out" style="margin-top:14px"></div>${NOTE}`;
  const check = () => ($("#go").disabled = !$("#home").value || !$("#away").value || $("#home").value === $("#away").value);
  const fill = async () => {
    const t = (await api(`/v1/teams?league=${$("#lg").value}`)).items;
    for (const id of ["home", "away"]) $(`#${id}`).innerHTML = `<option value="">${id === "home" ? "Domicile…" : "Extérieur…"}</option>` + t.map((x) => `<option>${esc(x)}</option>`).join("");
    check();
  };
  $("#lg").addEventListener("change", fill);
  $("#home").addEventListener("change", check); $("#away").addEventListener("change", check);
  $("#go").addEventListener("click", async () => {
    const out = $("#out"); out.innerHTML = skel(2, 160);
    try {
      const r = await api(`/v1/predict?league=${$("#lg").value}&home=${encodeURIComponent($("#home").value)}&away=${encodeURIComponent($("#away").value)}`);
      const m = r.markets, P = [m["1"].p, m.X.p, m["2"].p];
      const NAMES = { "1": r.home, X: "Match nul", "2": r.away, "over_2.5": "Plus de 2,5 buts", "under_2.5": "Moins de 2,5 buts", btts_yes: "Les deux équipes marquent", btts_no: "Une équipe au moins ne marque pas" };
      out.innerHTML = `<section class="card hero-match rise"><div class="meta">${esc(lgName(r.league))} · estimation</div>
          <div class="versus"><div class="side">${crest(r.home, "lg")}<b>${esc(r.home)}</b></div><div class="mid"><span class="big tnum">${fr(r.expected_goals.home, 1)}–${fr(r.expected_goals.away, 1)}</span><span>buts attendus</span></div><div class="side">${crest(r.away, "lg")}<b>${esc(r.away)}</b></div></div>
          <div>${pbar(P, { lg: true })}${plabels(P, [r.home, "Nul", r.away])}</div></section>
        <div class="cols-2" style="margin-top:14px">
          <section class="card pad rise" style="--i:1;display:grid;gap:14px;align-content:start"><h3>Marchés</h3>
            ${Object.entries(m).map(([k, v]) => `<div><div class="row" style="justify-content:space-between;font-size:14.5px"><span>${esc(NAMES[k] || k)}</span><b class="tnum">${pct(v.p, 1)} <span class="muted">· cote juste ${v.fair_odds ? fr(v.fair_odds, 2) : "–"}</span></b></div><div class="track" style="margin-top:6px"><i data-w="${v.p * 100}" style="width:0;background:var(--ink)"></i></div></div>`).join("")}</section>
          <section class="card pad rise" style="--i:2;display:grid;gap:14px;align-content:start"><h3>Scores les plus probables</h3><div class="scores">${r.top_scores.map((s) => `<div><b class="tnum">${esc(s.score.replace("-", "–"))}</b><span>${pct(s.p, 1)}</span></div>`).join("")}</div>
            <p class="muted" style="margin:0">${esc(r.notice)} Cote juste = 1 / probabilité : une cote plus élevée ne garantit rien, le modèle peut se tromper.</p></section></div>`;
      activate(out);
    } catch (e) { out.innerHTML = failure(e); }
  });
  fill();
}

/* ---------- Routeur ---------- */
const app = $("#app");
function route(h) {
  if (h.startsWith("#/performance")) return { view: "performance" };
  if (h.startsWith("#/estimer")) return { view: "estimer" };
  if (h.startsWith("#/suivi")) return { view: "suivi" };
  if (h.startsWith("#/cotes")) return { view: "cotes" };
  if (h.startsWith("#/resultats")) return { view: "matchs", tab: "resultats" };
  if (h.startsWith("#/predictions") || h.startsWith("#/avenir")) return { view: "matchs", tab: "predictions" };
  const d = h.match(/^#\/jour\/(\d{4}-\d{2}-\d{2})/);
  return { view: "matchs", tab: "jour", day: d ? d[1] : TODAY };
}
let current = "";
async function showView(view, keepScroll = false) {
  const tok = { stale: false }; showView.tok && (showView.tok.stale = true); showView.tok = tok;
  hideTip();
  const r = route(state.back);
  try {
    if (view === "performance") await viewPerformance(app, tok);
    else if (view === "suivi") await viewTracking(app, tok);
    else if (view === "estimer") await viewPredict(app, tok);
    else if (view === "cotes") await viewCaptured(app, tok);
    else if (r.tab === "resultats") await viewResults(app, tok);
    else if (r.tab === "predictions") await viewPredictions(app, tok);
    else await viewDay(app, tok, r.day);
  } catch (e) { if (!tok.stale) app.innerHTML = `<div style="padding-top:24px">${failure(e)}</div>`; }
  if (!tok.stale && !keepScroll) { scrollTo({ top: 0, behavior: "auto" }); onScroll(); }
}
async function render() {
  const h = location.hash || "#/";
  const s = h.match(/^#\/m(?:atch)?\/(?:(match|upcoming)\/)?(\d+)/);
  if (!s) state.back = h;
  const r = route(state.back);
  $$("#nav a").forEach((a) => (a.dataset.nav === (r.view === "cotes" ? "matchs" : r.view) ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (!s) closeSheet();
  const key = state.back.replace(/^#\/(avenir)$/, "#/predictions");
  if (current !== key) { current = key; await showView(r.view, !!s); }
  if (s) openSheet(s[1] || "match", s[2]);
}
addEventListener("hashchange", render);
render();
