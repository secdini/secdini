"""Offline tests: SAM.gov, Claude and Gmail are all faked. Run: python -m unittest -v"""

import json
import os
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import config  # noqa: E402
import db  # noqa: E402
import sam_monitor as sm  # noqa: E402

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "sam_search_sample.json").read_text())
EMPTY = {"totalRecords": 0, "opportunitiesData": []}


class FakeResponse:
    def __init__(self, status=200, body=None, headers=None):
        self.status_code, self._body, self.headers = status, body, headers or {}
        self.text = json.dumps(body) if body is not None else ""

    def json(self):
        return self._body


class FakeSession:
    """Answers requests per NAICS code from a dict of {naics: [response, ...]}."""

    def __init__(self, by_naics, default=None):
        self.by_naics = {k: list(v) for k, v in by_naics.items()}
        self.default = default or FakeResponse(body=EMPTY)
        self.calls = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def get(self, url, params, timeout):
        self.calls.append(dict(params))
        queue = self.by_naics.get(params["ncode"])
        return queue.pop(0) if queue else self.default


def no_sleep(_):
    pass


class TempDb(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "sam.db"
        self.conn = db.connect(self.path)

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()


class FetchTests(unittest.TestCase):
    def test_request_parameters(self):
        s = FakeSession({"561612": [FakeResponse(body=FIXTURE)]})
        out = sm.fetch(s, "KEY", "561612", date(2026, 11, 26), date(2026, 11, 27), sm.CallBudget(10))
        self.assertEqual(len(out), 2)
        p = s.calls[0]
        self.assertEqual((p["api_key"], p["ncode"], p["limit"], p["offset"]), ("KEY", "561612", 100, 0))
        self.assertEqual((p["postedFrom"], p["postedTo"]), ("11/26/2026", "11/27/2026"))

    def test_paginates_until_total(self):
        page1 = {"totalRecords": 150, "opportunitiesData": [{"noticeId": f"a{i}"} for i in range(100)]}
        page2 = {"totalRecords": 150, "opportunitiesData": [{"noticeId": f"b{i}"} for i in range(50)]}
        s = FakeSession({"1": [FakeResponse(body=page1), FakeResponse(body=page2)]})
        out = sm.fetch(s, "K", "1", date.today(), date.today(), sm.CallBudget(10))
        self.assertEqual(len(out), 150)
        self.assertEqual([c["offset"] for c in s.calls], [0, 100])

    def test_retries_429_then_succeeds(self):
        s = FakeSession({"1": [FakeResponse(429), FakeResponse(503), FakeResponse(body=FIXTURE)]})
        budget = sm.CallBudget(10)
        out = sm.fetch(s, "K", "1", date.today(), date.today(), budget, sleep=no_sleep)
        self.assertEqual(len(out), 2)
        self.assertEqual(budget.used, 3)

    def test_long_retry_after_gives_up_immediately(self):
        s = FakeSession({"1": [FakeResponse(429, headers={"Retry-After": "86400"})]})
        with self.assertRaisesRegex(sm.SamError, "quota"):
            sm.fetch(s, "K", "1", date.today(), date.today(), sm.CallBudget(10), sleep=no_sleep)
        self.assertEqual(len(s.calls), 1)

    def test_bad_key_is_not_retried(self):
        s = FakeSession({"1": [FakeResponse(403, body={"error": "x"})]})
        with self.assertRaisesRegex(sm.SamError, "API key"):
            sm.fetch(s, "K", "1", date.today(), date.today(), sm.CallBudget(10), sleep=no_sleep)
        self.assertEqual(len(s.calls), 1)

    def test_normalize_fields(self):
        o = sm.normalize(FIXTURE["opportunitiesData"][0], "Security guards and patrol", "2026-11-27")
        self.assertEqual(o["agency"], "GENERAL SERVICES ADMINISTRATION › PBS R11 ACQUISITION")
        self.assertEqual(o["set_aside"], "Total Small Business Set-Aside (FAR 19.5)")
        self.assertEqual(o["deadline"], "2026-12-15T14:00:00-05:00")
        self.assertEqual(o["_place"], "Washington, DC")
        missing = sm.normalize(FIXTURE["opportunitiesData"][1], "x", "2026-11-27")
        self.assertEqual(missing["link"], "https://sam.gov/opp/ffeeddccbbaa99887766554433221100/view")
        self.assertEqual(missing["set_aside"], "")


class CollectTests(TempDb):
    def test_one_failure_does_not_stop_the_rest_and_dedupes_across_codes(self):
        s = FakeSession({
            "561612": [FakeResponse(body=FIXTURE)],
            "561621": [FakeResponse(400, body={"error": "bad"})],
            "541512": [FakeResponse(body=FIXTURE)],  # same notices again
        })
        new, errors = sm.collect(self.conn, s, "K", date.today(), date.today(), sm.CallBudget(10), sleep=no_sleep)
        self.assertEqual(len(new), 2)
        self.assertEqual({o["category"] for o in new}, {"Security guards and patrol"})
        self.assertEqual(len(errors), 1)
        self.assertIn("561621", errors[0])
        self.assertEqual(len(s.calls), 6, "every NAICS code still queried")

    def test_budget_skips_remaining_codes(self):
        s = FakeSession({})
        _, errors = sm.collect(self.conn, s, "K", date.today(), date.today(), sm.CallBudget(2), sleep=no_sleep)
        self.assertEqual(len(s.calls), 2)
        self.assertEqual(len(errors), 4)
        self.assertTrue(all("SAM_MAX_CALLS" in e for e in errors))

    def test_second_run_finds_nothing_new(self):
        for expected in (2, 0):
            s = FakeSession({"561612": [FakeResponse(body=FIXTURE)]})
            new, _ = sm.collect(self.conn, s, "K", date.today(), date.today(), sm.CallBudget(10))
            self.assertEqual(len(new), expected)


def fake_claude(text="Line 1\nLine 2\nWorth pursuing: yes", fail_ids=()):
    def create(**kwargs):
        if any(i in kwargs["messages"][0]["content"] for i in fail_ids):
            raise RuntimeError("boom")
        return SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text=text)])

    client = SimpleNamespace(messages=SimpleNamespace(create=mock.Mock(side_effect=create)),
                             beta=SimpleNamespace(messages=SimpleNamespace(create=mock.Mock(side_effect=create))))
    return client


class SummaryTests(TempDb):
    def seed(self):
        s = FakeSession({"561612": [FakeResponse(body=FIXTURE)]})
        new, _ = sm.collect(self.conn, s, "K", date.today(), date.today(), sm.CallBudget(10))
        return {o["id"]: o for o in new}

    def test_summaries_isolated_and_retried_next_run(self):
        new = self.seed()
        client = fake_claude(fail_ids=("Access Control",))
        with mock.patch("anthropic.Anthropic", return_value=client), mock.patch.dict(os.environ, {"CLAUDE_MODEL": "claude-opus-5-5"}):
            errors = sm.summarize_pending(self.conn, new, 40)
        self.assertEqual(len(errors), 1)
        self.assertEqual(len(db.needing_summary(self.conn, 40)), 1, "failed one is left for next run")
        kwargs = client.beta.messages.create.call_args.kwargs
        self.assertEqual(kwargs["model"], "claude-opus-5-5")
        self.assertEqual(kwargs["fallbacks"], "default")
        self.assertIn("<posting>", kwargs["messages"][0]["content"])

    def test_other_models_use_plain_endpoint(self):
        new = self.seed()
        client = fake_claude()
        with mock.patch("anthropic.Anthropic", return_value=client), mock.patch.dict(os.environ, {"CLAUDE_MODEL": "claude-haiku-5-5"}):
            self.assertEqual(sm.summarize_pending(self.conn, new, 40), [])
        self.assertEqual(client.messages.create.call_count, 2)
        self.assertEqual(client.beta.messages.create.call_count, 0)

    def test_refusal_is_an_error_not_a_summary(self):
        client = SimpleNamespace(messages=SimpleNamespace(create=lambda **k: SimpleNamespace(stop_reason="refusal", content=[])))
        with self.assertRaisesRegex(RuntimeError, "declined"):
            sm.summarize(client, {"title": "t", "agency": "a", "set_aside": "", "deadline": "", "category": "c"}, "claude-haiku-5-5")


class DigestAndEmailTests(TempDb):
    def test_digest_groups_escapes_and_reports_errors(self):
        s = FakeSession({"561612": [FakeResponse(body=FIXTURE)]})
        sm.collect(self.conn, s, "K", date.today(), date.today(), sm.CallBudget(10))
        subject, text, html_body = sm.build_digest(db.unsent(self.conn), ["561621: HTTP 500"], date(2026, 11, 27))
        self.assertEqual(subject, "SAM digest Nov 27: 2 new postings")
        self.assertIn("== Security guards and patrol (2) ==", text)
        self.assertIn("561621: HTTP 500", text)
        self.assertIn("&lt;Upgrade&gt;", html_body)
        self.assertNotIn("<Upgrade>", html_body)

    def test_rows_marked_sent_only_after_successful_email(self):
        s = FakeSession({"561612": [FakeResponse(body=FIXTURE)]})
        env = {"SAM_API_KEY": "K", "DIGEST_EMAIL": "me@example.com", "EMAIL_APP_PASSWORD": "pw", "SAM_DB": str(self.path)}
        with mock.patch.dict(os.environ, env), mock.patch.object(config, "DB_PATH", self.path), \
                mock.patch("requests.Session", return_value=s), \
                mock.patch.object(sm, "email", side_effect=OSError("smtp down")):
            self.assertEqual(sm.main(["--no-summary"]), 1)
        self.assertEqual(len(db.unsent(self.conn)), 2)

        # Next day: SAM has nothing new, email works, yesterday's postings go out.
        sent = mock.Mock()
        with mock.patch.dict(os.environ, env), mock.patch.object(config, "DB_PATH", self.path), \
                mock.patch("requests.Session", return_value=FakeSession({})), \
                mock.patch.object(sm, "email", sent):
            self.assertEqual(sm.main(["--no-summary"]), 0)
        self.assertIn("2 new postings", sent.call_args.args[0])
        self.assertEqual(len(db.unsent(self.conn)), 0)

    def test_email_builds_multipart_message(self):
        smtp = mock.MagicMock()
        with mock.patch.dict(os.environ, {"DIGEST_EMAIL": "me@example.com", "EMAIL_APP_PASSWORD": "pw"}):
            sm.email("Subj", "plain", "<p>html</p>", smtp_factory=smtp)
        server = smtp.return_value.__enter__.return_value
        server.login.assert_called_once_with("me@example.com", "pw")
        msg = server.send_message.call_args.args[0]
        self.assertEqual(msg["To"], "me@example.com")
        self.assertTrue(msg.is_multipart())


class DbMigrationTests(unittest.TestCase):
    def test_old_database_gets_emailed_column_without_resending(self):
        import sqlite3

        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "sam.db"
            old = sqlite3.connect(path)
            old.executescript(db.SCHEMA)
            old.execute("INSERT INTO opps (id, category, title, found) VALUES ('x', 'c', 't', '2026-01-01')")
            old.commit()
            old.close()
            conn = db.connect(path)
            self.assertEqual(db.unsent(conn), [])
            conn.close()


class DashboardTests(TempDb):
    def test_imports_and_renders_without_secrets(self):
        s = FakeSession({"561612": [FakeResponse(body=FIXTURE)]})
        sm.collect(self.conn, s, "K", date.today(), date.today(), sm.CallBudget(10))
        with mock.patch.dict(os.environ, {}, clear=True), mock.patch.object(config, "DB_PATH", self.path):
            import dashboard

            client = dashboard.app.test_client()
            r = client.get("/")
            self.assertEqual(r.status_code, 200)
            body = r.get_data(as_text=True)
            self.assertIn("Unarmed Guard Services", body)
            self.assertIn("&lt;Upgrade&gt;", body)
            r = client.get("/?cat=Facilities+support")
            self.assertIn("Nothing saved yet in this category", r.get_data(as_text=True))
            self.assertEqual(client.get("/?cat=nope").status_code, 404)

    def test_due_labels(self):
        import dashboard
        from datetime import datetime, timezone

        now = datetime(2026, 11, 27, 12, tzinfo=timezone.utc)
        self.assertEqual(dashboard.due_label("2026-11-29T12:00:00+00:00", now), ("2 days left", "bad"))
        self.assertEqual(dashboard.due_label("2026-12-20T12:00:00+00:00", now), ("23 days left", "ok"))
        self.assertEqual(dashboard.due_label("2026-11-20T12:00:00+00:00", now)[0], "Closed")


if __name__ == "__main__":
    unittest.main()
