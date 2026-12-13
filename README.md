# continuity

A Claude Code plugin that keeps a long session's sense of continuity across context compaction.

When a conversation fills the context window, Claude Code compacts it: everything so far is replaced by one summary. A summary keeps *what* happened and tends to lose *why*: the reasons behind decisions, the options turned down, the open threads, the feel of the collaboration. This plugin adds four things around every compaction of the main conversation:

1. **A handoff note, written with everything still in view.** Just before the compaction, a fork of the session (the session's own model, over its own transcript, served from the prompt cache) writes a note to itself:
   - where we are;
   - decisions and why;
   - open threads;
   - how the user works;
   - the feel of it;
   - in our own words: six to ten short exchanges copied word for word, because the actual lines carry a texture that no description of them does;
   - where to look.

   Each quoted line is checked against the conversation: one found there is kept with the conversation's own characters (case, punctuation, typos), one that isn't is left out, and a closing line says how many were found. Each note is saved under `~/.claude/continuity/<session id>/`.
2. **Standing instructions for the summariser**, for automatic compactions too: keep decisions with their reasons, the options rejected, every open thread and the current state. They come after anything typed after `/compact`.
3. **The note comes back right after the summary**, as Claude's own message. It carries the path of the session's full transcript, which keeps everything from before the compaction, so details can be looked up there.

4. **A page of a journal, for someone who was not there.** The handoff note is addressed to the same session a moment later. In the same reply, below the note, Claude writes a second and separate document for another reader: a different Claude session, or this one many compactions on, with nothing but the page. It says what happened in the stretch since the page before it, what exists now and where, what was learned, what it was like, and what was left open, with absolute dates and every name explained.
   - One page per compaction, under `~/.claude/journal/<session id>/page-<time>.md`.
   - When a month is over, its pages are put together into `month-YYYY-MM.md`, once, by one request over the pages alone. The pages stay. A session's months hold that session only: sessions are never mixed.
   - `~/.claude/journal/INDEX.md` lists the sessions: project folder (where the session started, not where a later `cd` took it), days, number of pages, latest title.
   - Once the index exists, one line of the system prompt tells every session where the journal is, since a journal nobody is told about is written for nobody.

   The journal stays on the machine: nothing is sent anywhere, and the page is asked to hold no password, token or key.

`/handoff` writes a note on demand, without compacting: a checkpoint you can read. It says how many quoted lines were found word for word. `/journal` writes a page on demand: a session that ends before it ever compacts leaves no page unless you ask for one.

If anything fails (there is nothing to fork yet, the model doesn't answer, an error), the compaction is Claude Code's own, as if the plugin weren't there. A reply that holds the note alone gives the note alone, and a journal that cannot be written never costs the note. A subagent's own compactions pass through untouched.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install continuity --marketplace gabriel-berzescu/claude-continuity
```

Answer `y` to add the marketplace, then pick a scope (user, so it runs in every session). From a shell, use `claude plugin install continuity --marketplace gabriel-berzescu/claude-continuity`. In the desktop app, where `/plugin` does not run, click + next to the prompt box, then Plugins, Add marketplace with `gabriel-berzescu/claude-continuity`, then Add plugin.

While developing, load it from a working copy instead: `claude --plugin-dir <path to this folder>`, or name the folder in `CLAUDE_CODE_PLUGIN_DIRS`.

It is a hooks module (a "mod"), built on Claude Code's early-access function-hooks API, and tested with Claude Code 2.1.310.

## Goes well with

- A **Compact instructions** section in your `CLAUDE.md`. The compactor reads it, and the heading is free-form. Say what to keep: decisions and reasons, open threads, state, the collaboration's tone.
- A larger auto-compact window (`/autocompact`), so compaction happens rarely, and `"idleCompaction": false` in your settings if you don't want a session compacted while it sits idle.

## What it costs

At each compaction, one extra model request over the transcript (mostly read from the prompt cache), for both documents: a note of about 1,800 words and a journal page of 500 to 800. Checking the quotes takes a few tens of milliseconds, even over a long session. `/handoff` and `/journal` each cost one such request. Once a month in a session that lasts that long, one small request over that month's pages. The line in the system prompt is about sixty words.

## Develop

```sh
claude plugin validate .
claude plugin test .
```

`tests/continuity.test.ts` and `tests/journal.test.ts` stand in for the engine: the fork, the files, the compaction. A live check: run a short session with `claude -p --input-format stream-json --plugin-dir .`, send a few messages, then `/handoff`, `/compact` and a question that needs what was said before.

## License

MIT
