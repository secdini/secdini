"""Shared settings. Safe to import anywhere: reads no secrets at import time."""

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("SAM_DB", BASE_DIR / "sam.db"))

# Order matters: a posting that matches several codes is filed under the first
# category that finds it.
CATEGORIES = {
    "Security guards and patrol": ["561612"],
    "Security systems and alarms": ["561621"],
    "Facilities support": ["561210"],
    "IT and cybersecurity": ["541512", "541519"],
    "Security consulting and assessments": ["541690"],
}

SAM_SEARCH_URL = "https://api.sam.gov/opportunities/v2/search"
SAM_PAGE_SIZE = 100
TIMEZONE = "America/New_York"

DEFAULT_CLAUDE_MODEL = "claude-opus-5-5"


def env_int(name, default):
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default
