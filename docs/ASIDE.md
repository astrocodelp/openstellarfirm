# Aside browser (optional)

[Aside](https://aside.com) is an agentic browser for the Mac. If you use it,
your assistants can use it too: list its browser profiles, search Aside's
memory, ask Aside's own agent to do something on the sites you are logged in
to, or run browser code with your cookies. It is **off until you turn it on**,
and the app never installs Aside or signs you in.

## Turning it on

1. Install Aside and its command line program, `aside`, and sign in. Aside's
   page for developers says how:
   <https://docs.aside.com/help/developers>.
2. In OpenStellarFirm open **Settings, Aside browser** and tick **Let
   assistants use Aside**.
3. The page says what it found: Aside's version and tools, or what is missing
   (no `aside` program, or not signed in) with a link to the install page.
   Press **Check again** after you fix it.

The app looks for `aside` along your PATH, then in `~/.local/bin`,
`/opt/homebrew/bin` and `/usr/local/bin`. If yours is elsewhere, paste the full
path from Aside's **Settings, Developers** into **Path to the aside program**.
Only a full path ending in `/aside` is accepted.

To check, the app runs `aside --version` and `aside account list --json`, and
reads only whether an account has a session. When an answer first calls one of
Aside's tools, the app starts `aside mcp` on this computer and talks to it over
its standard input and output; it stops it when the answer ends or you press
Stop. A scheduled check by the main assistant never uses Aside.

Aside is lent to every assistant while it is on. The assistant's instructions
name it as "Aside browser", and its tools are named `aside_<tool>`.

## What asks for your Approve

| Tool               | What it does                                                                                  | Asks?            |
| ------------------ | --------------------------------------------------------------------------------------------- | ---------------- |
| `browser_profiles` | Lists Aside's browser profiles.                                                               | Runs on its own. |
| `memory_search`    | Searches Aside's memory (notes about you, people, sites).                                     | Runs on its own. |
| `exec`             | Aside's agent acts on your logged-in sites and returns a session id.                          | **Every time.**  |
| `repl`             | Runs Playwright-style JavaScript in your real browser, with your cookies (up to 120 seconds). | **Every time.**  |

- `exec` and `repl` show a card with **every argument** the assistant would
  send, the prompt or the code in full. There is no **Always allow** for them.
  If the arguments are too long to show whole, the call is not made.
- The two reads ask too once the answer has already read something from
  outside (your files, mail, the screen, a web page, a connection's answer,
  including an earlier Aside answer), because their arguments could carry it
  out. Nothing of Aside's is ever remembered.
- Any tool a later Aside adds asks every time until the app is taught it.
- On `exec` and `repl` the app fills Aside's `agent` field with
  `openstellarfirm`, so Aside shows you which app is acting. The model cannot
  name another app there.

What Aside then does, and what it sends where, is up to Aside and your Aside
account.
