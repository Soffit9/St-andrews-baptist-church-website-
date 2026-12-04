# Turning the assistant on

The assistant ships **switched off**. Until a key is added, the question box
on the home page and the panel on the admin dashboard don't appear at all,
and the routes behind them answer "switched off". Nothing else about the site
changes.

Everything below happens on the Pi. Nothing here should ever be pasted into a
chat, committed to git, or emailed — `config.json` is gitignored precisely so
it stays on the Pi.

## 1. Get a key

1. Go to <https://platform.claude.com/> and sign in, or make an account.
2. Open **Settings → API keys** (`platform.claude.com/settings/keys`).
3. Click **Create key**. Name it something like `church-website`.
4. **Scope it to a workspace.** There's a workspace option when you create
   the key — set it. A key with no workspace has to name one on every
   single request, and if you skip this the site's assistant will just say
   the request was refused. (If you've already made an unscoped key, you
   don't have to redo it — see `ai_workspace_id` in the settings table.)
5. Pick **Linked account: yourself**, and an expiration you're happy with.
6. The key starts with `sk-ant-` and **is shown once**. Copy it now. If you
   lose it you can't look it up again; you just make a new one.
7. Before you leave, set a monthly ceiling under **Settings → Spend
   limits**. Do this even though the site has its own caps — this is the
   only limit Anthropic itself enforces, and it's the one that can't be
   got around by a bug in my code.

The key is a payment credential. Treat it like a bank card number: don't
paste it into a chat, don't commit it, don't email it.

## 2. Put it in config.json

```bash
sudo -u church nano /home/church/st-andrews-baptist-church-website-/backend/config.json
```

Add `ai_api_key` alongside what's already in there:

```json
{
  "secret_key": "... leave alone ...",
  "password_hash": "... leave alone ...",
  "ai_api_key": "sk-ant-..."
}
```

Mind the comma after the line above it. JSON is fussy about that, and the
site won't start if it's wrong.

## 3. Restart

```bash
sudo systemctl restart sabc-backend
curl -s localhost/api/ai/status
```

You want `{"enabled":true,"public":true}`. If it still says `false`, the key
didn't land — check for a missing comma, then:

```bash
sudo journalctl -u sabc-backend -n 30 --no-pager
```

## Settings you can change

All optional, all in `config.json`, all take effect on restart.

| Key | Default | What it does |
| --- | --- | --- |
| `ai_api_key` | *(none)* | The key. No key, no assistant. |
| `ai_model` | `claude-haiku-5-5` | Which model. Haiku is the cheap fast one and is the right default for short answers off a small amount of text. |
| `ai_workspace_id` | *(none)* | Only needed if the key wasn't scoped to a workspace when you created it. Find it under Settings → Workspaces; it looks like `wrkspc_01ABC...`. Leave it out for a scoped key. |
| `ai_public_enabled` | `true` | Set to `false` to keep the admin panel but remove the public question box. |
| `ai_per_ip_hourly` | `12` | Questions one visitor can ask per hour. |
| `ai_admin_hourly` | `40` | Changes one signed-in person can work out per hour. |
| `ai_daily_total` | `150` | Everything, everyone, per day. The real backstop on the bill. |

To switch the whole thing off again, delete the `ai_api_key` line and
restart. Both front ends disappear; nothing breaks.

## What it can and can't touch

The public box can only read what's already published on the website. It
cannot write anything, and there is no route from it that writes anything.
It is never shown a prayer request, the admin roster, the change log or the
photo gallery.

The admin panel can reword text on the content pages and add an event. It
goes through the same `/api/store` route the manual forms use, so the
access-level check there is the only thing that can authorise a write — the
assistant has no powers of its own and can't outrank whoever is signed in. A
View Only account is refused outright.

It is not wired to admin accounts, passwords, authenticator settings, prayer
requests or the change log at all, for anyone, at any level.

Nothing is saved until a person clicks Apply. Every applied change goes into
the Change Log, marked as the assistant's and stamped with who approved it,
where it can be reverted like any other change.

## Costs

Each question is a few hundred tokens in and a couple of hundred out, so on
Haiku the public box costs a fraction of a cent per question. With the
default caps the ceiling is small. The reason the caps exist is that the
public box is reachable by the whole internet, and without them somebody
could sit on it.

## Don't raise the worker count

The service file runs gunicorn with `-w 1 --threads 4`. The caps above are
counted in the process's own memory, so a second worker would keep its own
separate tally and every limit would quietly double. Threads are fine —
they share memory, and the counters are locked against two requests
landing at once. The same applies to the login lockout, which uses the
same mechanism.

## Tests

```bash
python3 tests/test_assistant.py        # 53 checks on the boundaries
python3 tests/attack_assistant.py      # 41 attempted attacks
python3 tests/attack_lockout.py        # 5 checks on the login lockout

python3 tests/assistant_ui_server.py   # then, in another terminal:
python3 tests/assistant_ui_check.py    # 46 checks in a real browser
```

None of them call the real API or spend anything.

## What the audit changed

Worth knowing, because one of these was not about the assistant at all.

**The login lockout could be walked straight past.** `CF-Connecting-IP` is
the header Cloudflare uses to pass on a visitor's real address, and it was
believed whoever sent it. Anyone able to reach the Pi without going through
Cloudflare — on the church wifi, say — could send a different address on
every request, land in a fresh lockout bucket each time, and try passwords
forever. Fifteen out of fifteen guesses got through in testing. The header
is now only believed when the request actually arrives from the local
proxy; otherwise the address it really came from is used.

**A long page could have been silently cut in half.** Page text was
shortened before the assistant saw it, the assistant can only rewrite what
it was shown, and applying that would have replaced the whole field — so a
rewrite of the About page would have thrown away everything past the cut.
The diff would have shown it, but anyone skimming before clicking Apply
would have lost the text. Fields that are too long to rewrite safely are
now refused outright, with a message saying to edit that one by hand.

**Provider errors are no longer passed through.** An error from the API can
quote your key or your account id back at you. The routes now look up a
message by code instead of forwarding whatever came back, so there is no
path by which that text reaches a browser.

Also fixed: a mis-typed number in `config.json` used to take the site down
with a 500; a JSON array instead of an object did the same to both routes;
the counters could grow without end under a flood of distinct addresses;
field names that mean something special to JavaScript objects
(`__proto__`, `constructor`, `prototype`) are refused; and the routes now
refuse a body over 16KB rather than letting someone push 25MB at a route
that reads a 600-character question.
