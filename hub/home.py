"""The Home page: one request that sums up a day, week, month, quarter or year across cards, tasks, handoffs and usage."""

import re
import threading
import time
from datetime import datetime, timedelta

from . import db
from .library import unrecorded_projects
from .usage import budget_state, priced_rows

PERIODS = ("1", "7", "30", "90", "365")  # today, a week, a month, a quarter, a year
FEED_LIMIT = 40
DUE_AHEAD = 7
DAY_SLACK = 2  # how far the caller's day may be from the server's; covers every time zone

build_lock = threading.Lock()
last_build = {}  # (day, days) -> (when the build started, its result)


def _day(today):
    """The caller's local day when it's a real date close to the server's own, otherwise the server's day."""
    here = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", today or "", re.ASCII):
        try:
            day = datetime.strptime(today, "%Y-%m-%d")
            if abs((day - here).days) <= DAY_SLACK:
                return day
        except (ValueError, OverflowError):
            pass
    return here


def _owner_projects():
    """Maps every attachment or event owner (card, task or project) to its project name."""
    names = {}
    for r in db.conn.execute("SELECT id, project FROM cards"):
        names[r["id"]] = r["project"]
    for r in db.conn.execute("SELECT t.id, p.name FROM tasks t JOIN projects p ON p.id=t.project_id"):
        names[f"task:{r['id']}"] = r["name"]
    for r in db.conn.execute("SELECT id, name FROM projects"):
        names[f"project:{r['id']}"] = r["name"]
    return names


def home(today="", days=7) -> dict:
    """Builds run one at a time, and a request that waited for one that started after it arrived takes that result,
    so many requests at once cost a build or two instead of one each."""
    days = int(days) if str(days) in PERIODS else 7
    base = _day(today)
    key, asked = (base, days), time.monotonic()
    with build_lock:
        started, result = last_build.get(key, (0, None))
        if started < asked:
            started, result = time.monotonic(), build(base, days)
            last_build.clear()
            last_build[key] = (started, result)
        return result


def build(base, days) -> dict:
    d = lambda n: (base + timedelta(days=n)).strftime("%Y-%m-%d")
    day_now = d(0)
    start = (base - timedelta(days=days - 1)).timestamp()
    prev = (base - timedelta(days=2 * days - 1)).timestamp()
    end = (base + timedelta(days=1)).timestamp()
    q = lambda sql, args=(): [dict(r) for r in db.conn.execute(sql, args)]
    one = lambda sql, args=(): db.conn.execute(sql, args).fetchone()[0]

    # Sessions: cards that started in the period, wherever they came from.
    live = "deleted_at IS NULL"
    sessions = {"count": one(f"SELECT COUNT(*) FROM cards WHERE {live} AND created_at>=? AND created_at<?", (start, end)),
                "before": one(f"SELECT COUNT(*) FROM cards WHERE {live} AND created_at>=? AND created_at<?", (prev, start)),
                "by_source": q(f"SELECT source name, COUNT(*) n FROM cards WHERE {live} AND created_at>=? AND created_at<? GROUP BY source ORDER BY n DESC", (start, end))}

    # Trashed cards and archived projects stay off the page, as they do on the board and in the library.
    owners = _owner_projects()
    archived = {r["name"] for r in db.conn.execute("SELECT name FROM projects WHERE status='archived'")}
    kept = "card_id NOT IN (SELECT id FROM cards WHERE deleted_at IS NOT NULL)"
    shown = lambda rows: [r for r in rows if owners.get(r["card_id"], "") not in archived]
    recent = shown(q(f"SELECT card_id, created_at FROM attachments WHERE kind='handoff' AND created_at>=? AND created_at<? AND {kept} ORDER BY created_at DESC", (prev, end)))
    handoff_rows = [r for r in recent if r["created_at"] >= start]
    handoffs = {"count": len(handoff_rows), "before": len(recent) - len(handoff_rows),
                "newest": {"project": owners.get(handoff_rows[0]["card_id"], ""), "at": handoff_rows[0]["created_at"]} if handoff_rows else None,
                "missing": unrecorded_projects()}

    # Tasks, laned by due date. Tasks are only open or done, so the lanes come from the dates.
    open_tasks = q("SELECT t.id, t.title, t.due, t.priority, p.name project, p.id project_id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.status!='done' AND p.status!='archived'")
    week_end = d(DUE_AHEAD - 1)
    lane = lambda t: "none" if not t["due"] else "overdue" if t["due"] < day_now else "today" if t["due"] == day_now else "week" if t["due"] <= week_end else "later"
    lanes = {k: [] for k in ("overdue", "today", "week", "later", "none")}
    for t in open_tasks:
        lanes[lane(t)].append(t)
    done = q("SELECT t.updated_at FROM tasks t WHERE t.status='done' AND t.updated_at>=? AND t.updated_at<? ORDER BY t.updated_at DESC", (start, end))
    tasks = {"open": len(open_tasks), "projects": len({t["project_id"] for t in open_tasks}), "done": len(done), "last_done": done[0]["updated_at"] if done else None,
             "lanes": {k: {"count": len(v), "next": min((t["due"] for t in v if t["due"]), default="")} for k, v in lanes.items()},
             "oldest_undated": one("SELECT MIN(t.created_at) FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.status!='done' AND t.due='' AND p.status!='archived'")}
    due = sorted(lanes["overdue"] + lanes["today"] + lanes["week"], key=lambda t: (t["due"], t["title"].lower()))[:6]

    # Tokens and money: Claude usage by day, priced with the model price list.
    cols = "COALESCE(SUM(input + cache_write + cache_read + output), 0)"
    tokens = {"total": one(f"SELECT {cols} FROM usage_daily WHERE day>=? AND day<=?", (d(1 - days), day_now)),
              "before": one(f"SELECT {cols} FROM usage_daily WHERE day>=? AND day<=?", (d(1 - 2 * days), d(-days)))}
    costs, _ = priced_rows(day_now, min(day_now[:7] + "-01", d(1 - 2 * days)))
    tokens["cost"] = sum(c["cost"] for c in costs if c["day"] >= d(1 - days))
    tokens["cost_before"] = sum(c["cost"] for c in costs if d(1 - 2 * days) <= c["day"] <= d(-days))
    budget = budget_state(day_now, costs)
    by_model = {}
    for c in costs:
        if c["day"] >= d(1 - days):
            by_model[c["model"]] = by_model.get(c["model"], 0) + c["cost"]
    tokens["by_model"] = [{"name": k, "cost": v} for k, v in sorted(by_model.items(), key=lambda kv: -kv[1]) if v > 0][:5]
    budget["days_left"] = ((base.replace(day=28) + timedelta(days=4)).replace(day=1) - base).days - 1

    # Activity per project, three ways, so the page can switch between them without another request.
    per = {}
    for r in q(f"SELECT project, COUNT(*) n FROM cards WHERE {live} AND created_at>=? AND created_at<? AND project!='' GROUP BY project", (start, end)):
        per.setdefault(r["project"], {"name": r["project"], "sessions": 0, "tokens": 0, "done": 0})["sessions"] = r["n"]
    for r in q(f"SELECT c.project, {cols} n FROM usage_daily u JOIN cards c ON c.id=u.card_id WHERE u.day>=? AND u.day<=? AND c.project!='' AND c.deleted_at IS NULL GROUP BY c.project", (d(1 - days), day_now)):
        per.setdefault(r["project"], {"name": r["project"], "sessions": 0, "tokens": 0, "done": 0})["tokens"] = r["n"]
    for r in q("SELECT p.name, COUNT(*) n FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.status='done' AND t.updated_at>=? AND t.updated_at<? GROUP BY p.name", (start, end)):
        per.setdefault(r["name"], {"name": r["name"], "sessions": 0, "tokens": 0, "done": 0})["done"] = r["n"]
    for name in archived:
        per.pop(name, None)
    projects = sorted(per.values(), key=lambda p: (-p["sessions"], -p["tokens"], p["name"].lower()))

    progress = q("SELECT p.id, p.name, SUM(t.status='done') done, COUNT(*) total, MAX(t.updated_at) at FROM tasks t JOIN projects p ON p.id=t.project_id"
                 " WHERE p.status='active' GROUP BY p.id HAVING SUM(t.status!='done') > 0 ORDER BY at DESC LIMIT 5")

    # The feed: what happened, newest first, from the records the hub already keeps.
    feed = []
    for r in q(f"SELECT id, source, title, project, created_at FROM cards WHERE {live} AND created_at>=? AND project NOT IN (SELECT name FROM projects WHERE status='archived')"
               " ORDER BY created_at DESC LIMIT ?", (prev, FEED_LIMIT)):
        feed.append({"type": "session", "at": r["created_at"], "source": r["source"], "title": r["title"], "project": r["project"], "card": r["id"]})
    for r in shown(q(f"SELECT card_id, kind, name, path, created_at FROM attachments WHERE kind IN ('handoff', 'digest') AND created_at>=? AND {kept} ORDER BY created_at DESC LIMIT ?", (prev, 2 * FEED_LIMIT))):
        feed.append({"type": r["kind"], "at": r["created_at"], "title": r["name"], "project": owners.get(r["card_id"], ""), "owner": r["card_id"], "path": r["path"]})
    for r in q("SELECT t.id, t.title, t.status, t.created_at, t.updated_at, p.name project FROM tasks t JOIN projects p ON p.id=t.project_id WHERE p.status!='archived' AND (t.created_at>=? OR (t.status='done' AND t.updated_at>=?))"
               " ORDER BY MAX(t.created_at, t.updated_at) DESC LIMIT ?", (prev, prev, FEED_LIMIT)):
        if r["created_at"] >= prev:
            feed.append({"type": "task_added", "at": r["created_at"], "title": r["title"], "project": r["project"], "task": r["id"]})
        if r["status"] == "done" and r["updated_at"] >= prev:
            feed.append({"type": "task_done", "at": r["updated_at"], "title": r["title"], "project": r["project"], "task": r["id"]})
    titles = {r["id"]: r["title"] for r in db.conn.execute("SELECT id, title FROM tasks")}
    added = {e["task"]: e for e in feed if e["type"] == "task_added"}
    for r in q("SELECT card_id, detail, at FROM events WHERE kind='mcp' AND at>=? ORDER BY at DESC LIMIT ?", (prev, FEED_LIMIT)):
        tid = r["card_id"][5:] if r["card_id"].startswith("task:") else ""
        if tid not in titles or owners.get(r["card_id"], "") in archived:
            continue  # the task is gone, or its project is archived
        if r["detail"].startswith("added through MCP"):
            if tid in added:
                added[tid]["via"] = "mcp"  # one line for a task Claude added, not two
            continue  # the rest of this event is the task's title, not a list of changes
        changes = r["detail"].split(": ", 1)[1] if ": " in r["detail"] else ""
        feed.append({"type": "mcp", "at": r["at"], "title": titles.get(tid, ""), "changes": changes, "project": owners.get(r["card_id"], ""), "task": tid})
    feed.sort(key=lambda e: -e["at"])

    digest = next(iter(shown(q(f"SELECT card_id, path, created_at FROM attachments WHERE kind='digest' AND {kept} ORDER BY created_at DESC LIMIT 20"))), None)
    return {"today": day_now, "days": days, "sessions": sessions, "handoffs": handoffs, "tasks": tasks, "due": due, "tokens": tokens, "budget": budget,
            "projects": projects[:8], "progress": progress, "feed": feed[:FEED_LIMIT],
            "digest": {"at": digest["created_at"], "owner": digest["card_id"], "path": digest["path"], "project": owners.get(digest["card_id"], "")} if digest else None,
            "active_projects": len({p for p in per if per[p]["sessions"]})}
