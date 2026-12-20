# 08 · The court: live dashboard and the Roman morning report

Build last, on a cheap model, only after specs 02–06 work. Served by Sedena's own server, in the website's style (reuse the design tokens from web/src/styles/global.css, copied into a small stylesheet; don't import from web/).

## Live dashboard: GET http://localhost:8787/
- One page that refreshes every 5 seconds from GET /api/status (data from the ledger only).
- Shows: uptime and last heartbeat; incidents arriving; each item's current step (investigate → fix → verify → PR) with check results as passed / failed / not checked; the sweep queue; restarts; spend versus NIGHT_BUDGET_USD.

## The morning report as a Roman edict: GET http://localhost:8787/report
The report is an edict brought before the court: a herald (praeco) unrolls a scroll and reads it aloud.
- Start screen: a sealed scroll (off-white parchment, red wax seal with the Sedena mark) on a dark stone background, with the line "A message from the night watch" and a button "Break the seal".
- On click: the seal breaks, the scroll unrolls (CSS animation, about 1.5 s, respecting reduced motion), and the report appears in a serif typeface on the parchment, headed "ACTA DIURNA · <date>" and "Ave. The watch reports:".
- The text is exactly the report from spec 06 (numbers from the ledger), grouped as: Fires put out, Fires prevented, Left for you, Caught myself, Restarts, Cost. Nothing invented. A check that did not run says "not checked".
- A "Hear the herald" button reads the report aloud with the browser's built-in speech synthesis (window.speechSynthesis), so it costs nothing and needs no API key. A Stop button too.
- Closing line: "The watch ends. Vale." plus the list of pull requests waiting for approval, as links.
- The Telegram message from spec 06 starts with "📜 ACTA DIURNA" and links to this page.

## Done when
With a test ledger, / shows live status, and /report shows the seal, unrolls the scroll with the correct numbers, and reads it aloud on click.
