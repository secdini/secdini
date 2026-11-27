"""SQLite storage for postings. Used by both the monitor and the dashboard."""

import sqlite3

SCHEMA = """
CREATE TABLE IF NOT EXISTS opps (
  id TEXT PRIMARY KEY,   -- SAM noticeId
  category TEXT, title TEXT, agency TEXT, set_aside TEXT,
  deadline TEXT, link TEXT, summary TEXT, found TEXT  -- found = date first seen (YYYY-MM-DD)
);
"""

# Columns added after the original schema. Each is added once, if missing.
MIGRATIONS = {
    # 0 = not yet included in a successfully sent digest.
    "emailed": "ALTER TABLE opps ADD COLUMN emailed INTEGER NOT NULL DEFAULT 0",
}


def connect(path, readonly=False):
    if readonly:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    else:
        conn = sqlite3.connect(path)
        conn.executescript(SCHEMA)
        cols = {r[1] for r in conn.execute("PRAGMA table_info(opps)")}
        for col, sql in MIGRATIONS.items():
            if col not in cols:
                conn.execute(sql)
                if col == "emailed":
                    # Rows that existed before this column were already emailed
                    # by the old script; don't resend them.
                    conn.execute("UPDATE opps SET emailed = 1")
        conn.commit()
    conn.row_factory = sqlite3.Row
    return conn


def insert_new(conn, opp):
    """Insert a posting if its id is unseen. Returns True if it was new."""
    cur = conn.execute(
        """INSERT OR IGNORE INTO opps
           (id, category, title, agency, set_aside, deadline, link, summary, found, emailed)
           VALUES (:id, :category, :title, :agency, :set_aside, :deadline, :link, NULL, :found, 0)""",
        opp,
    )
    conn.commit()
    return cur.rowcount == 1


def needing_summary(conn, limit):
    return conn.execute(
        "SELECT * FROM opps WHERE summary IS NULL ORDER BY found DESC, id LIMIT ?", (limit,)
    ).fetchall()


def set_summary(conn, opp_id, summary):
    conn.execute("UPDATE opps SET summary = ? WHERE id = ?", (summary, opp_id))
    conn.commit()


def unsent(conn):
    return conn.execute("SELECT * FROM opps WHERE emailed = 0 ORDER BY found, id").fetchall()


def mark_emailed(conn, ids):
    conn.executemany("UPDATE opps SET emailed = 1 WHERE id = ?", [(i,) for i in ids])
    conn.commit()


def browse(conn, category=None, limit=200):
    if category:
        return conn.execute(
            "SELECT * FROM opps WHERE category = ? ORDER BY found DESC, COALESCE(deadline, '') = '', deadline LIMIT ?", (category, limit)
        ).fetchall()
    return conn.execute("SELECT * FROM opps ORDER BY found DESC, COALESCE(deadline, '') = '', deadline LIMIT ?", (limit,)).fetchall()


def counts_by_category(conn):
    return {r["category"]: r["n"] for r in conn.execute("SELECT category, COUNT(*) AS n FROM opps GROUP BY category")}
