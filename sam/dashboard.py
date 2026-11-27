"""Phone-friendly dashboard for saved postings. Reads sam.db; needs no secrets.

Reach it over Tailscale at http://<pi-tailscale-name>:5000. Never port-forward it.
"""

import os
from datetime import datetime

from flask import Flask, abort, render_template_string, request

import config
import db

app = Flask(__name__)

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SAM Monitor</title>
<style>
  :root { --bg:#f5f6f8; --card:#fff; --text:#15181e; --muted:#5b6472; --border:#dde2e9;
          --accent:#1d4ed8; --soft:#e5edff; --warn:#9a5b00; --warnbg:#fff4dc; --bad:#b42318; --badbg:#fde8e6;
          --ok:#157347; --okbg:#e3f5eb; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0f1216; --card:#171b21; --text:#e8ebf0; --muted:#98a2b1; --border:#2b323c;
            --accent:#7aa5ff; --soft:#1b2741; --warn:#f2b45a; --warnbg:#33270f; --bad:#ff8a7d; --badbg:#3a1714;
            --ok:#6fd39b; --okbg:#12301f; }
  }
  * { box-sizing:border-box }
  body { margin:0; background:var(--bg); color:var(--text); font:15px/1.45 system-ui,-apple-system,sans-serif }
  header { position:sticky; top:0; background:var(--card); border-bottom:1px solid var(--border); padding:10px 16px }
  h1 { font-size:18px; margin:0 0 8px }
  .chips { display:flex; gap:6px; overflow-x:auto; padding-bottom:2px }
  .chips a { flex:none; text-decoration:none; color:var(--text); border:1px solid var(--border);
             border-radius:999px; padding:5px 11px; font-size:13px; white-space:nowrap }
  .chips a.on { background:var(--soft); color:var(--accent); border-color:var(--accent); font-weight:600 }
  main { max-width:760px; margin:0 auto; padding:12px 16px 40px }
  .card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:12px 14px; margin-bottom:10px }
  .card h2 { font-size:15px; margin:0 0 4px; overflow-wrap:anywhere }
  .card h2 a { color:var(--text); text-decoration:none }
  .meta { color:var(--muted); font-size:13px; overflow-wrap:anywhere }
  .tags { display:flex; flex-wrap:wrap; gap:6px; margin:8px 0 }
  .tag { font-size:12px; padding:2px 8px; border-radius:999px; background:var(--bg); border:1px solid var(--border) }
  .ok { background:var(--okbg); color:var(--ok); border-color:transparent }
  .warn { background:var(--warnbg); color:var(--warn); border-color:transparent }
  .bad { background:var(--badbg); color:var(--bad); border-color:transparent }
  .sb { background:var(--soft); color:var(--accent); border-color:transparent }
  .summary { white-space:pre-line; font-size:14px; margin:0 }
  .empty { text-align:center; color:var(--muted); padding:40px 0 }
</style>
</head>
<body>
<header>
  <h1>SAM Monitor</h1>
  <nav class="chips">
    <a href="?" class="{{ 'on' if not cat }}">All ({{ total }})</a>
    {% for c in categories %}
    <a href="?cat={{ c|urlencode }}" class="{{ 'on' if c == cat }}">{{ c }} ({{ counts.get(c, 0) }})</a>
    {% endfor %}
  </nav>
</header>
<main>
  {% for r in rows %}
  <article class="card">
    <h2>{% if r.link_ok %}<a href="{{ r.link }}" target="_blank" rel="noopener noreferrer">{{ r.title }}</a>{% else %}{{ r.title }}{% endif %}</h2>
    <div class="meta">{{ r.agency }}</div>
    <div class="tags">
      {% if r.due %}<span class="tag {{ r.due_class }}" title="{{ r.deadline }}">{{ r.due }}</span>{% endif %}
      {% if r.set_aside %}<span class="tag sb">{{ r.set_aside }}</span>{% endif %}
      {% if not cat %}<span class="tag">{{ r.category }}</span>{% endif %}
      <span class="tag">Found {{ r.found }}</span>
    </div>
    {% if r.summary %}<p class="summary">{{ r.summary }}</p>{% endif %}
  </article>
  {% else %}
  <p class="empty">Nothing saved yet{% if cat %} in this category{% endif %}.</p>
  {% endfor %}
</main>
</body>
</html>"""


def due_label(deadline, now=None):
    """('5 days left', 'ok') style label for a SAM responseDeadLine value."""
    if not deadline:
        return "", ""
    try:
        d = datetime.fromisoformat(deadline.replace("Z", "+00:00"))
    except ValueError:
        return deadline, ""
    now = now or datetime.now(d.tzinfo)
    days = (d.date() - now.date()).days
    if d < now:
        return "Closed", ""
    if days == 0:
        return "Due today", "bad"
    label = f"{days} day{'s' if days != 1 else ''} left"
    return label, "bad" if days <= 3 else "warn" if days <= 7 else "ok"


@app.route("/")
def index():
    cat = request.args.get("cat") or None
    if cat and cat not in config.CATEGORIES:
        abort(404)
    if not config.DB_PATH.exists():
        rows, counts = [], {}
    else:
        conn = db.connect(config.DB_PATH, readonly=True)
        try:
            raw = db.browse(conn, cat)
            counts = db.counts_by_category(conn)
        finally:
            conn.close()
        rows = []
        for r in raw:
            r = dict(r)
            r["due"], r["due_class"] = due_label(r["deadline"])
            r["link_ok"] = (r["link"] or "").startswith("https://")
            rows.append(r)
    return render_template_string(
        PAGE, rows=rows, cat=cat, categories=list(config.CATEGORIES), counts=counts, total=sum(counts.values())
    )


if __name__ == "__main__":
    # 0.0.0.0 so the Pi answers on its Tailscale address; keep router ports closed.
    app.run(host=os.environ.get("DASH_HOST", "0.0.0.0"), port=config.env_int("DASH_PORT", 5000))
