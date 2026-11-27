# SAM Monitor

Watches SAM.gov for new federal solicitations in five security-related NAICS
categories. It emails a daily digest with a 3-line Claude summary of each
posting, and serves a phone-friendly dashboard over Tailscale. Design notes and
known issues are in [CLAUDE.md](CLAUDE.md).

## Set up on the Pi

```bash
sudo timedatectl set-timezone America/New_York
git clone <this repo> ~/secdini && ln -s ~/secdini/sam ~/sam   # or copy the folder to ~/sam
cd ~/sam
python3 -m venv venv && ./venv/bin/pip install -r requirements.txt
cp env.sh.example env.sh && chmod 600 env.sh && nano env.sh   # fill in the four keys
./venv/bin/python -m unittest discover -s tests               # offline; should print OK
```

**First live run.** This prints the digest and sends no email:

```bash
. ./env.sh && ./venv/bin/python sam_monitor.py --dry-run --no-summary
```

Check that titles, agencies, set-asides and deadlines look right. Then run it
once without `--no-summary` to check the Claude summaries. Finally, run it
with no flags to send a real email.

**Schedule it** (`crontab -e`):

```
0 7 * * * cd ~/sam && . ./env.sh && ./venv/bin/python sam_monitor.py >> log.txt 2>&1
@reboot   cd ~/sam && ./venv/bin/python dashboard.py >> dash.log 2>&1
```

The dashboard is at `http://<pi-tailscale-name>:5000` from your phone. Don't
port-forward it.

## Flags and settings

| | |
|---|---|
| `--dry-run` | Print the digest instead of emailing it. Nothing is marked as sent. |
| `--no-summary` | Skip the Claude calls. |
| `--days N` | Widen the posted-date window, e.g. `--days 7` to backfill after downtime. |
| `SAM_MAX_CALLS` | Most SAM.gov requests allowed per run, retries included (default 10). |
| `MAX_SUMMARIES` | Most Claude calls allowed per run (default 40). |
| `CLAUDE_MODEL` | Model used for summaries (default `claude-opus-5-5`). |

If a run fails partway, nothing is lost. Postings that weren't summarized are
retried the next day. If the email fails to send, those postings go out with the
next digest.
