// ---------- home: the week at a glance
const HOME_PERIODS = {
  1: { seg: "1 day", head: "Today", within: "today", before: "yesterday", done: "Done today" },
  7: { seg: "7 days", head: "Last 7 days", within: "in the last 7 days", before: "the 7 days before", done: "Done, last 7 days" },
  30: { seg: "30 days", head: "Last 30 days", within: "in the last 30 days", before: "the 30 days before", done: "Done, last 30 days" },
  90: { seg: "90 days", head: "Last 90 days", within: "in the last 90 days", before: "the 90 days before", done: "Done, last 90 days" },
  365: { seg: "1 year", head: "Last 12 months", within: "in the last 12 months", before: "the 12 months before", done: "Done, last 12 months" },
};
const homePeriod = days => HOME_PERIODS[days] || HOME_PERIODS[7];
const HOME_METRICS = { sessions: "Sessions", tokens: "Tokens", done: "Tasks done" };
const HOME_FILTERS = { all: "All", sessions: "Sessions", handoffs: "Handoffs", tasks: "Tasks" };
const FEED_TYPES = { sessions: ["session"], handoffs: ["handoff", "digest"], tasks: ["task_added", "task_done", "mcp"] };
let home = null, homeLoaded = 0, homeT, homeBusy = false, homeAgain = false, homeTook = 0;
Object.assign(state, { homeDays: Object.hasOwn(HOME_PERIODS, load("kb.homeDays")) ? load("kb.homeDays") : "7", homeMetric: Object.hasOwn(HOME_METRICS, load("kb.homeMetric")) ? load("kb.homeMetric") : "sessions", homeFilter: "all", homeShown: 12 });

const HOME_ICONS = {
  session: "M4 17l6-6-6-6M12 19h8",
  handoff: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M9 14h6M9 18h4",
  digest: "M4 6h16M4 12h16M4 18h10",
  task: "m9 11 3 3 8-8M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9",
  mcp: "M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8",
};
const homeIcon = d => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"></path></svg>`;
const longDay = d => d ? new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "";
const plural = (n, one, many = one + "s") => `${num(n)} ${n === 1 ? one : many}`;

// One request at a time: a reload asked for while one is running waits for it, then runs once.
async function loadHome() {
  if (state.view !== "home") return;
  if (homeBusy) { homeAgain = true; return; }
  homeBusy = true; homeAgain = false;
  const t0 = Date.now();
  try { home = await api(`/api/home?today=${localDay()}&days=${state.homeDays}`); homeLoaded = Date.now(); renderHome(); }
  catch (e) { $("#homeView").innerHTML = `<div class="hm"><div class="notice">${esc(e.message)}</div></div>`; }
  finally { homeBusy = false; homeTook = Date.now() - t0; }
  if (homeAgain) homeSoon();
}
// After a live event, wait a moment for more of them, and longer when the last load was slow.
function homeSoon() { if (state.view === "home") { clearTimeout(homeT); homeT = setTimeout(loadHome, Math.max(1500, homeTook * 3)); } }
setInterval(() => { if (!document.hidden && state.view === "home") loadHome(); }, 60000);

function change(n, before, period) {
  if (!before && !n) return "";
  if (!before) return `New this period`;
  const d = n - before;
  return d === 0 ? `Same as ${period.before}` : d > 0 ? `${num(d)} more than ${period.before}` : `${num(-d)} fewer than ${period.before}`;
}
function homeTiles(h, period) {
  const s = h.sessions, ho = h.handoffs, t = h.tasks, k = h.tokens, L = t.lanes;
  const pct = k.before ? Math.round((k.total - k.before) / k.before * 100) : null;
  const tile = (view, label, value, note, tone, sub) => `<button class="hm-tile" data-go="${view}"><span class="l">${label}</span><b>${value}</b><span class="c ${tone}">${note || "&nbsp;"}</span><span class="s">${sub || "&nbsp;"}</span></button>`;
  return `<div class="hm-tiles">
    ${tile("board", "Sessions", num(s.count), esc(change(s.count, s.before, period)), "", esc(s.by_source.map(x => `${srcLabel(x.name)} ${num(x.n)}`).join(" · ")))}
    ${tile("library", "Handoffs saved", num(ho.count), ho.missing ? `${plural(ho.missing, "active project")} without a recent one` : "Every active project has one", ho.missing ? "tone-wait" : "tone-run",
      ho.newest ? `Newest: ${esc(ho.newest.project || "no project")}, ${ago(ho.newest.at)}` : "None in this period")}
    ${tile("tasks", "Open tasks", num(t.open), L.overdue.count ? `${num(L.overdue.count)} overdue${L.today.count ? ` · ${num(L.today.count)} due today` : ""}` : L.today.count ? `${num(L.today.count)} due today` : "Nothing overdue",
      L.overdue.count ? "tone-err" : L.today.count ? "tone-wait" : "tone-run", `${num(t.done)} closed ${period.within}`)}
    ${tile("usage", "Claude tokens", tok(k.total), pct === null ? "" : pct === 0 ? `Same as ${period.before}` : `${pct > 0 ? "Up" : "Down"} ${Math.abs(pct)}% on ${period.before}`, "",
      k.cost ? `About ${money(k.cost)} at API prices` : "")}
  </div>`;
}
function ring(n, of, color) {
  const c = 2 * Math.PI * 15, f = of ? Math.max(n ? .06 : 0, Math.min(1, n / of)) : 0;
  return `<svg viewBox="0 0 36 36" width="34" height="34" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="var(--col)" stroke-width="3"></circle>
    ${f ? `<circle cx="18" cy="18" r="15" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 18 18)"></circle>` : ""}
    <text x="18" y="22.5" text-anchor="middle" font-size="12" font-weight="600" fill="var(--text)">${n > 99 ? "99+" : n}</text></svg>`;
}
function homeLanes(h, period) {
  const t = h.tasks, L = t.lanes, later = L.later.count + L.none.count, all = t.open + t.done;
  const lane = (label, n, color, note) => `<button class="hm-lane" data-go="tasks" aria-label="${esc(label)}: ${n}">${ring(n, all, color)}<span style="min-width:0"><div class="n">${label}</div><div class="d">${note}</div></span></button>`;
  return `<section><div class="hm-sec-h"><h2>Tasks</h2><span class="sub">${t.open ? `${plural(t.open, "open task")} across ${plural(t.projects, "project")}` : "No open tasks"}</span><span class="spacer"></span><button class="btn link" data-go="tasks">Open Tasks</button></div>
    <div class="hm-lanes">
      ${lane("Overdue", L.overdue.count, "var(--err)", L.overdue.count ? `Oldest due ${esc(longDay(L.overdue.next))}` : "None")}
      ${lane("Due today", L.today.count, "var(--wait)", esc(longDay(h.today)))}
      ${lane("Next 7 days", L.week.count, "var(--accent)", L.week.next ? `Next: ${esc(longDay(L.week.next))}` : "Nothing due")}
      ${lane("Later or no date", later, "var(--end)", L.none.count ? `${num(L.none.count)} with no date` : "All dated")}
      ${lane(period.done, t.done, "var(--run)", t.last_done ? `Last ${ago(t.last_done)}` : "None yet")}
    </div></section>`;
}
function homeCost(h, period) {
  const k = h.tokens, b = h.budget, cost = k.cost || 0;
  const pct = k.cost_before ? Math.round((cost - k.cost_before) / k.cost_before * 100) : null;
  const note = pct === null ? "" : pct === 0 ? `Same as ${period.before}` : `${pct > 0 ? "Up" : "Down"} ${Math.abs(pct)}% on ${period.before}`;
  const models = k.by_model.length ? `<div class="hm-models">${k.by_model.map(m => `<div class="hm-model"><span class="n">${esc(m.name)}</span><span class="hm-track"><i style="width:${Math.max(1, m.cost / cost * 100)}%"></i></span><span class="v">${money(m.cost)}</span></div>`).join("")}</div>` : "";
  const month = new Date(h.today + "T12:00:00").toLocaleDateString(undefined, { month: "long" });
  const left = `${plural(b.days_left, "day")} left`;
  let budget;
  if (!b.monthly) {
    budget = `<div class="sub">${esc(month)} so far ${money(b.month)}, on course for ${money(b.projected)}. No monthly budget is set. <button class="btn link" data-go="settings">Set one</button></div>`;
  } else {
    const spent = Math.min(100, b.month / b.monthly * 100), coming = Math.max(0, Math.min(100 - spent, (b.projected - b.month) / b.monthly * 100)), over = b.projected > b.monthly;
    budget = `<div class="hm-legend" style="margin:0 0 6px"><span>${esc(month)} budget <b>${money(b.month)}</b> of ${money(b.monthly)}</span><span>On course for <b class="${over ? "tone-err" : ""}">${money(b.projected)}</b></span><span>${left}</span></div>
      <div class="hm-bar" role="img" aria-label="${esc(month)}: spent ${Math.round(spent)}% of the budget, on course for ${money(b.projected)}"><i style="width:${spent}%;background:${b.month >= b.monthly ? "var(--err)" : "var(--accent)"}"></i><i style="width:${coming}%;background:var(--wait);opacity:.75"></i></div>`;
  }
  return `<section class="hm-card"><div class="hm-sec-h"><h2>${h.days === 1 ? "Cost today" : `Cost, ${esc(period.head.toLowerCase())}`}</h2><span class="spacer"></span><button class="btn link" data-go="usage">Usage</button></div>
    <div class="sub" style="margin:-6px 0 8px">Estimated at API prices${h.days > 1 ? ` · about ${money(cost / h.days)} a day` : ""}</div>
    <div class="hm-big"><b>${money(cost)}</b><span class="sub">${esc(note)}</span></div>${models}
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line)">${budget}</div></section>`;
}
function homeChart(h, period) {
  const m = state.homeMetric, rows = h.projects.filter(p => p[m] > 0).sort((a, b) => b[m] - a[m]).slice(0, 6);
  const show = v => m === "tokens" ? tok(v) : num(v), max = Math.max(1, ...rows.map(p => p[m])), avg = rows.length ? rows.reduce((a, p) => a + p[m], 0) / rows.length : 0;
  const seg = `<span class="seg" role="group" aria-label="Measure">${Object.entries(HOME_METRICS).map(([k, t]) => `<button data-hmetric="${k}" aria-pressed="${k === m}">${t}</button>`).join("")}</span>`;
  const label = { sessions: "Sessions", tokens: "Claude tokens", done: "Tasks done" }[m];
  const body = rows.length ? `<div class="hm-chart" role="img" aria-label="${esc(label)} by project: ${esc(rows.map(p => `${p.name} ${show(p[m])}`).join(", "))}">
      ${rows.length > 1 ? `<div class="avg" style="bottom:${avg / max * 150}px"><span>Average ${show(Math.round(avg * 10) / 10)}</span></div>` : ""}
      ${rows.map(p => `<button class="hm-col" data-hproj="${esc(p.name)}" title="${esc(p.name)}: ${show(p[m])}"><span class="v">${show(p[m])}</span><i style="height:${Math.max(2, p[m] / max * 150)}px"></i></button>`).join("")}</div>
      <div class="hm-names" aria-hidden="true">${rows.map(p => `<span>${esc(p.name)}</span>`).join("")}</div>`
    : `<div class="empty">Nothing ${period.within}.</div>`;
  return `<section class="hm-card"><div class="hm-sec-h" style="align-items:center"><h2>Activity by project</h2><span class="spacer"></span>${seg}</div>
    <div class="sub" style="margin:-6px 0 8px">${label}, ${period.within}</div>${body}</section>`;
}
function feedRow(e) {
  const where = [e.project, ago(e.at)].filter(Boolean).join(" · ");
  const types = {
    session: () => ({ icon: "session", soft: srcClass(e.source), what: e.source === "manual" ? "Card added" : ["owui", "chatgpt", "grok"].includes(e.source) ? `${srcLabel(e.source)} chat` : ["chat", "project"].includes(e.source) ? srcLabel(e.source) : `${srcLabel(e.source)} session`,
      pill: srcLabel(e.source), act: `data-card="${esc(e.card)}"` }),
    handoff: () => ({ icon: "handoff", soft: "accent", what: "Handoff saved for", name: e.project || e.title, extra: e.project ? `${e.title} · ${ago(e.at)}` : ago(e.at), pill: "Handoff", act: `data-act="doc" data-owner="${esc(e.owner)}" data-path="${esc(e.path)}"` }),
    digest: () => ({ icon: "digest", soft: "plain", what: "Digest for", name: e.project || e.title, extra: e.project ? `${e.title} · ${ago(e.at)}` : ago(e.at), pill: "Digest", act: `data-act="doc" data-owner="${esc(e.owner)}" data-path="${esc(e.path)}"` }),
    task_added: () => e.via === "mcp" ? { icon: "mcp", soft: "code", what: "Claude added a task", pill: "MCP", act: `data-act="task" data-task="${esc(e.task)}"` }
      : { icon: "task", soft: "accent", what: "Task added", pill: "Task", act: `data-act="task" data-task="${esc(e.task)}"` },
    task_done: () => ({ icon: "task", soft: "run", what: "Task done", pill: "Done", act: `data-act="task" data-task="${esc(e.task)}"` }),
    mcp: () => ({ icon: "mcp", soft: "code", what: "Claude changed a task", pill: "MCP", act: e.task ? `data-act="task" data-task="${esc(e.task)}"` : "", extra: e.changes ? `${e.changes} · ` : "" }),
  };
  const r = (types[e.type] || types.session)();
  return `<button class="hm-row" ${r.act}><span class="ico soft-${r.soft}">${homeIcon(HOME_ICONS[r.icon])}</span>
    <span class="t"><div>${esc(r.what)} <b>${esc(r.name || e.title || "Untitled")}</b></div><div class="m">${esc(r.name ? r.extra : (r.extra || "") + where)}</div></span>
    <span class="tag soft-${r.soft}">${esc(r.pill)}</span></button>`;
}
function homeFeed(h) {
  const f = state.homeFilter, rows = f === "all" ? h.feed : h.feed.filter(e => FEED_TYPES[f].includes(e.type)), shown = rows.slice(0, state.homeShown);
  return `<section class="hm-card hm-feed"><div class="hm-sec-h"><h2>Recent activity</h2><span class="spacer"></span>
      <span class="seg" role="group" aria-label="Show">${Object.entries(HOME_FILTERS).map(([k, t]) => `<button data-hfilter="${k}" aria-pressed="${k === f}">${t}</button>`).join("")}</span></div>
    ${shown.map(feedRow).join("") || `<div class="hm-more sub">Nothing yet.</div>`}
    ${rows.length > shown.length ? `<div class="hm-more"><button class="btn link" id="homeMore">Show more</button></div>` : ""}</section>`;
}
function homeSide(h) {
  const tone = d => d < h.today ? "err" : d === h.today ? "wait" : "accent";
  const when = d => { if (d < h.today) return "Overdue"; if (d === h.today) return "Today"; const t = new Date(d + "T12:00:00"); return `${t.toLocaleDateString(undefined, { weekday: "short" })} ${t.getDate()}`; };
  const due = h.due.length ? h.due.map(t => `<button class="hm-due" data-act="task" data-task="${esc(t.id)}"><span class="w soft-${tone(t.due)}">${esc(when(t.due))}</span><span style="min-width:0"><div class="x">${esc(t.title)}</div><div class="m">${esc(t.project)}</div></span></button>`).join("")
    : `<div class="sub">Nothing due in the next 7 days.</div>`;
  const prog = h.progress.length ? h.progress.map(p => `<button class="hm-prog" data-proj="${esc(p.id)}"><span class="r"><span class="x">${esc(p.name)}</span><span class="m">${num(p.done)} of ${plural(p.total, "task")}</span></span><span class="hm-track"><i style="width:${p.total ? p.done / p.total * 100 : 0}%"></i></span></button>`).join("")
    : `<div class="sub">No active project has open tasks.</div>`;
  const d = h.digest;
  return `<div class="hm-side">
    <section class="hm-card"><div class="hm-sec-h"><h2>Due soon</h2></div>${due}</section>
    <section class="hm-card"><div class="hm-sec-h"><h2>Project progress</h2></div>${prog}</section>
    <section class="hm-card hm-digest"><div class="hm-sec-h"><h2>Weekly digests</h2></div>
      <p>${plural(h.active_projects, "project")} had sessions ${homePeriod(h.days).within}. ${d ? `The newest digest is for ${esc(d.project || "a project")}, ${ago(d.at)}.` : "No digests yet."} They're also made every Monday by themselves.</p>
      <div class="acts"><button class="btn primary" id="homeDigest">Generate digests</button>${d ? `<button class="btn" data-act="doc" data-owner="${esc(d.owner)}" data-path="${esc(d.path)}">Read the newest</button>` : ""}</div></section>
  </div>`;
}
function renderHome() {
  const el = $("#homeView");
  if (state.view !== "home" || !home) return;
  const period = homePeriod(home.days);
  el.innerHTML = `<div class="hm">
    <div class="hm-head"><h2>${period.head}</h2><span class="sub" id="homeUpdated"></span><span class="spacer"></span>
      <span class="seg" role="group" aria-label="Period">${Object.entries(HOME_PERIODS).map(([d, p]) => `<button data-hdays="${d}" aria-pressed="${home.days === Number(d)}">${p.seg}</button>`).join("")}</span></div>
    ${homeTiles(home, period)}
    ${homeLanes(home, period)}
    <div class="hm-pair">${homeCost(home, period)}${homeChart(home, period)}</div>
    <div class="hm-split">${homeFeed(home)}${homeSide(home)}</div>
  </div>`;
  homeUpdated();
}
function homeUpdated() { const u = $("#homeUpdated"); if (u && homeLoaded) u.textContent = "Updated " + ago(homeLoaded / 1000); }
setInterval(homeUpdated, 30000);

$("#homeView").addEventListener("click", async e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.hdays) { state.homeDays = b.dataset.hdays; store("kb.homeDays", state.homeDays); state.homeShown = 12; return loadHome(); }
  if (b.dataset.hmetric) { state.homeMetric = b.dataset.hmetric; store("kb.homeMetric", state.homeMetric); return renderHome(); }
  if (b.dataset.hfilter) { state.homeFilter = b.dataset.hfilter; state.homeShown = 12; return renderHome(); }
  if (b.id === "homeMore") { state.homeShown += 12; return renderHome(); }
  if (b.dataset.go) return showView(b.dataset.go);
  if (b.dataset.card) return openDrawer(b.dataset.card);
  if (b.dataset.hproj || b.dataset.proj) {
    const p = b.dataset.proj ? projById(b.dataset.proj) : projByName(b.dataset.hproj);
    if (!p) return toast("That project is no longer in the library");
    state.libProjectId = p.id; state.libMode = "project"; return showView("library");
  }
  if (b.id === "homeDigest") return homeDigests(b);
});
async function homeDigests(btn) {
  btn.disabled = true; btn.textContent = "Generating…";
  try {
    let job = await post("/api/digests", {});
    toast("Writing digests for the projects active this week. This can take a few minutes.");
    while (job.status === "running") { await new Promise(r => setTimeout(r, 4000)); job = await api(`/api/jobs/${job.id}`); }
    if (job.status === "error") throw new Error(job.error);
    const n = job.result?.projects?.length || 0, failed = job.result?.failed?.length || 0;
    toast(failed ? `${plural(n, "digest")} saved, ${num(failed)} failed. Details are in the hub's log` : n ? `${plural(n, "digest")} saved to the library` : "No project was active this week, so there was nothing to write");
    loadHome();
  } catch (e) { toast(e.message); }
  finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = "Generate digests"; } }
}
