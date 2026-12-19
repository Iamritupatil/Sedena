# 06 · Reporter, cost meter and budget cap

## Cost meter (src/cost/)
- Record the model cost of every model call (Investigator, Reporter, and Tirion runs if its output reports cost) in the ledger.
- NIGHT_BUDGET_USD (default 3): when the night's spend reaches it, no new item starts; running items finish their current step.

## Reporter (src/report/)
- Numbers come from code reading the ledger, never from a model. A model (OMEGA_MODEL) may only phrase short sentences around numbers it is given.
- Layout:
  - 🔥 Fires put out: count, then per incident: what broke, how many errors, and whether "SonarQube flagged this line N days before it broke" (only if a match was recorded), plus the proof line and PR link.
  - 🛡️ Fires prevented: siblings found, fixed and checked, with PR links.
  - 🙋 Left for you: each item with its reason.
  - 🕵️ Caught myself: rejected fixes and why.
  - 🔌 Restarts: when it stopped, when it resumed, what was not repeated.
  - 💸 Cost and idle time.
  - 👉 Needs you: PRs to approve and items to look at.
- Any check that did not run shows "not checked".
- Write runs/report-YYYY-MM-DD.md, and send it with Telegram's sendMessage (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID). Record "sent" so a restart never sends it twice.
- Run it on an Omega schedule at 07:00 local time (see Omega cookbook example 41, "nightly scheduled agent"), and on demand with `sedena report`.

## Done when
`sedena report` on a test ledger produces the layout above with correct numbers, and a fake Telegram client receives exactly one message.
