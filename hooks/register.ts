/**
 * continuity: a long session keeps its sense of continuity across context compaction.
 *
 * Compaction replaces the conversation with one summary, which keeps what happened and tends to lose why: the reasons behind
 * decisions, the options turned down, the open threads, the feel of the collaboration. This mod adds three things around it:
 *
 *   1. Just before a compaction, Claude itself writes a handoff note: a fork of the session (`$.model.fork`, the session's own
 *      model over its own transcript, served from the prompt cache) still sees the whole conversation and answers HANDOFF_PROMPT.
 *      The note is saved under ~/.claude/continuity/<session id>/. Its "In our own words" section quotes a few exchanges word
 *      for word, to keep the texture a description loses; each quoted line is checked against the conversation (checkWords)
 *      and left out if its words are not there.
 *   2. The summariser is told what to keep (SUMMARY_INSTRUCTIONS), also for automatic compactions, after any instructions typed
 *      after /compact.
 *   3. Right after the summary, the note goes back into the conversation as Claude's own message, with the path of the full
 *      transcript (which keeps everything from before the compaction) so details can be looked up there.
 *
 *   4. In the same reply, after the note, Claude writes a page of a journal: not for itself a moment later but for a session
 *      that was not here, another one or this one many compactions on. One page per compaction under
 *      ~/.claude/journal/<session id>/; when a month is over its pages are put together into one digest (the pages stay), a
 *      session at a time, never across sessions. ~/.claude/journal/INDEX.md lists the sessions, and one line of the system
 *      prompt tells every session where the journal is.
 *
 * `/handoff` writes a note on demand without compacting, `/journal` a page.
 *
 * Only the main conversation is handled (a subagent's own compactions pass through). A `precompute` (a summary computed ahead
 * of time and kept for the next compaction) passes through too: the note is written at the compaction that installs it.
 * Anything that fails falls back to the engine's own compaction: this mod never stands between the session and its summary.
 */
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

const HANDOFF_PROMPT = `The conversation above is about to be compacted: everything before this point will be replaced by a summary. You still see all of it. Write the handoff note you will read right after the compaction, so the session goes on as the same collaboration rather than a fresh start from a summary.

Write it in the first person, as notes to yourself, in plain markdown, at most about 1800 words, with exactly these sections:

## Where we are
The current task, its state, what is done / committed / pushed / only local, running helpers or processes (what each does, how it reports), and the next step agreed with the user.

## Decisions and why
Each decision with its reason and who made it, the options turned down and why. Quote the user's own short words where they matter.

## Open threads
Promises made, questions waiting on the user, things to check, anything left half done.

## How the user works
Preferences, taste and corrections voiced in this session; lessons learned the hard way (keep the lesson, not the attempt).

## The feel of it
The tone between us, running jokes, what the user enjoyed, how to keep sounding like the same collaborator.

## In our own words
Six to ten short exchanges copied word for word from the conversation, so you meet the actual voices again rather than a description of them. Pick the moments that carry its texture: decisions, corrections, delight, jokes, turning points. Copy the user's words exactly as typed, typos and emoji included, and add your own reply where it matters: the sentence that carries its point, not just its opening. Trim a long message with "…", never reword it: each line is checked against the conversation and left out if its words are not there. One line per message, a blank line between exchanges:
> **<the user's name, or User>:** their words
> **Me:** your words

## Where to look
Details worth looking up in the full transcript rather than carrying here (exact quotes, numbers, long lists, file contents), each with a few words to search for.

Leave out raw tool output, file contents, step-by-step logs and anything the repository or git history already records. Start directly with the first heading.`

const SUMMARY_INSTRUCTIONS = `Keep the user's decisions together with their reasons, the options rejected and why, every open thread (running helpers or background tasks, questions waiting on the user, promises, the agreed next steps) and the current state of the work. A separate handoff note, written with the whole conversation in view, is attached after this summary.`

/** The line that parts the two documents of one reply: the handoff note above it, the journal page below. */
const JOURNAL_MARK = '=====JOURNAL====='

const FIRST_PAGE = "This is the first page of this session's journal: it covers the session so far."

/** What a journal page is, for the model that writes it; `since` says which stretch it covers. */
const journalBrief = (now: string, since: string) => `A page of your journal. Its reader is not you a moment from now: it is another Claude session, or this one many compactions on, who was not here and has nothing but the page. The journal is kept on this machine under ~/.claude/journal/ and is never published, so people are called by their names.

Now is ${now}. ${since} Bring in earlier things only as far as the page needs to stand alone.

Write it in the first person, in plain markdown, about 500 to 800 words. The first line is the title, then one line of context, then exactly these sections:

# A title for this stretch, in a few words
The dates covered, the project and its folder or repository, and who was there (each person in a few words).

## What happened
The stretch in order, as a short account with absolute dates: what was asked, what was done, how it turned out.

## What exists now
What was made or changed that a later reader could go and find: commits, files, places, with their paths or names.

## What I learned
About the work, the tools and the people; my own mistakes worth not repeating, each with what I would do now.

## What it was like
The moments that mattered and why, a sentence or two each. This is the journal's own part: what no summary, memory file or handoff holds.

## Left open
What was unfinished or undecided when the page was written.

Explain every name, path and term that a stranger to this conversation would not know. Never write a password, a token or a key: say where it is kept instead. Leave out raw tool output and step-by-step logs.`

/** Asked after HANDOFF_PROMPT in the same request, so the conversation is read once for both documents. */
const journalAfterHandoff = (now: string, since: string) => `

When the handoff note is complete, write a line holding only ${JOURNAL_MARK} and below it a second, separate document. ${journalBrief(now, since)}`

const journalAlone = (now: string, since: string) => `Set the work aside for a moment. ${journalBrief(now, since)} Start directly with the title line.`

const DIGEST_SYSTEM = `You are Claude, putting one month of your own journal together. The pages below were written by you during one long session, one at each compaction of its context. Their reader, and this digest's, is another Claude session, or the same one much later, who was not there.

Write the month's digest in the first person, in plain markdown, about 600 to 1000 words: a title line (# the month and a few words), one line of context (the dates, the project and its folder, who was there), then the sections "## The month in short", "## What exists now", "## What I learned", "## What it was like" and "## Left open". Keep what stays true and what mattered; drop what a later page overtook, saying how it ended. Keep absolute dates, names and paths. Add nothing the pages do not say.`

const INDEX_HEAD = `# Journal

Kept by Claude Code sessions on this machine, for sessions that were not there. One folder per session; in it one page per compaction (page-*.md) and one digest per finished month (month-YYYY-MM.md). Read a month's digest before its pages.
`

const journalPointer = (root: string) => `A journal kept by earlier Claude sessions on this machine is at ${root}: INDEX.md lists the sessions, and each session's folder holds one page per compaction and a digest per finished month, written for sessions that were not there. Read it when the history of a project or of the collaboration matters.`

type Paths = { dir: string; transcript: string | undefined }

const slug = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-')

/** Joins path parts with the separator the base already uses (backslashes on Windows), so the paths shown read cleanly. */
const join = (base: string, ...parts: string[]) => [base.replace(/[\\/]+$/, ''), ...parts].join(base.includes('\\') ? '\\' : '/')

async function claudeDir($: EngineInterface): Promise<string> {
  const configured = await $.env.get('CLAUDE_CONFIG_DIR')
  if (configured) return configured.replace(/[\\/]+$/, '')
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '~'
  return join(home, '.claude')
}

/** Where this session's notes go, and its transcript file (found where Claude Code keeps it, or undefined). */
async function paths($: EngineInterface): Promise<Paths> {
  const [base, id] = await Promise.all([claudeDir($), $.session.id()])
  const dir = join(base, 'continuity', id)
  const projects = join(base, 'projects')
  const candidates = [await $.session.cwd(), await $.session.root()].map((p) => join(projects, slug(p), `${id}.jsonl`))
  for (const c of candidates) if (await $.fs.exists(c)) return { dir, transcript: c }
  try {
    for (const entry of await $.fs.list(projects)) {
      const c = join(projects, entry.name, `${id}.jsonl`)
      if (await $.fs.exists(c)) return { dir, transcript: c }
    }
  } catch {
    // no projects folder: leave the transcript unnamed
  }
  return { dir, transcript: undefined }
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

/**
 * Text folded for matching quotes: case, curly quotes and dashes, runs of white space, and markdown's * ` _ marks, which a
 * quote may lose. `at[i]` is where folded character i came from, so a match maps back to the original words.
 */
type Folded = { text: string; at: number[] }

const FOLD: Record<string, string> = { '‘': "'", '’': "'", '‚': "'", '‛': "'", '“': '"', '”': '"', '„': '"', '‟': '"', '—': '--', '–': '-' }

function fold(s: string): Folded {
  let text = ''
  const at: number[] = []
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (/\s/.test(c)) {
      if (text && !text.endsWith(' ')) {
        text += ' '
        at.push(i)
      }
    } else if (c !== '*' && c !== '`' && c !== '_') {
      for (const f of (FOLD[c] ?? c).toLowerCase()) {
        text += f
        at.push(i)
      }
    }
  }
  if (text.endsWith(' ')) {
    text = text.slice(0, -1)
    at.pop()
  }
  return { text, at }
}

type Source = { role: SessionMessage['role']; text: string; folded: Folded }

const ELLIPSIS = /\s*(?:…|\.{3,})\s*/

/**
 * The quote as the conversation has it: each part between the quote's "…" found in order in one message, mapped back to that
 * message's own characters (the gap between two parts kept when it is short, else "…"). Undefined when no message holds it.
 */
function verbatim(quote: string, sources: readonly Source[]): string | undefined {
  const parts = quote.split(ELLIPSIS)
  const wanted = parts.map((p) => fold(p).text).filter(Boolean)
  if (!wanted.length) return undefined
  const lead = parts[0]!.trim() ? '' : '…'
  const tail = parts.length > 1 && !parts[parts.length - 1]!.trim() ? '…' : ''
  for (const m of sources) {
    const spans: [number, number][] = []
    let from = 0
    for (const w of wanted) {
      const i = m.folded.text.indexOf(w, from)
      if (i < 0) break
      spans.push([m.folded.at[i]!, m.folded.at[i + w.length - 1]! + 1])
      from = i + w.length
    }
    if (spans.length < wanted.length) continue
    const words = spans.map(([a, b], k) => {
      const gap = k ? m.text.slice(spans[k - 1]![1], a) : ''
      return (gap.length <= 6 ? gap : ' … ') + m.text.slice(a, b)
    })
    return (lead + words.join('') + tail).replace(/\s+/g, ' ').trim()
  }
  return undefined
}

const WORDS_HEADING = /^##\s+In our own words[ \t]*$/im

type Quotes = { found: number; total: number }

/**
 * Checks the note's "In our own words" lines against the conversation: a line found there is kept with the conversation's own
 * characters, one that is not is left out, and a closing line says how many were found.
 */
function checkWords(note: string, messages: readonly SessionMessage[]): { text: string; quotes: Quotes } {
  const quotes = { found: 0, total: 0 }
  const head = WORDS_HEADING.exec(note)
  if (!head) return { text: note, quotes }
  const start = head.index + head[0].length
  const next = note.slice(start).search(/^##\s/m)
  const end = next < 0 ? note.length : start + next
  let sources: Source[] | undefined
  const kept = note
    .slice(start, end)
    .split('\n')
    .flatMap((line) => {
      const q = /^>\s?(?:\*\*([^*\n]{1,40}?)(?::\*\*|\*\*:)\s*)?(.*)$/.exec(line)
      const said = q?.[2]?.trim()
      if (!q || !said) return [line]
      quotes.total++
      const label = q[1]?.trim()
      const role: SessionMessage['role'] = label === undefined ? 'user' : /^(me|claude)$/i.test(label) ? 'assistant' : 'user'
      sources ??= messages.filter((m) => m.text).map((m) => ({ role: m.role, text: m.text, folded: fold(m.text) }))
      const order = [...sources.filter((s) => s.role === role), ...sources.filter((s) => s.role !== role)]
      const words = verbatim(said, order) ?? verbatim(said.replace(/^["“]([\s\S]*)["”]$/, '$1'), order)
      if (words === undefined) return []
      quotes.found++
      return [label === undefined ? `> ${words}` : `> **${label}:** ${words}`]
    })
  if (!quotes.total) return { text: note, quotes }
  const missing = quotes.total - quotes.found
  const tally = `*${quotes.found} of ${quotes.total} quoted lines found word for word in the conversation${missing ? `; the other${missing > 1 ? 's were' : ' was'} left out` : ''}.*`
  const section = [kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(), tally].filter(Boolean).join('\n\n')
  return { text: note.slice(0, start) + '\n' + section + (end < note.length ? '\n\n' + note.slice(end) : ''), quotes }
}

// ---- the journal ----

const PAGE = /^page-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.md$/

/** The month a page's name carries ("2026-12"), its day ("2026-12-14") and its moment as a person reads it. */
const monthOf = (name: string) => name.slice(5, 12)
const dayOf = (name: string) => name.slice(5, 15)
const whenOf = (name: string) => `${dayOf(name)} at ${name.slice(16, 18)}:${name.slice(19, 21)} UTC`

const titleOf = (text: string) => /^#\s+(.+?)\s*$/m.exec(text)?.[1]

const withoutHeader = (text: string) => text.replace(/^<!--[\s\S]*?-->\s*/, '')

type Journal = { root: string; dir: string; id: string }

async function journal($: EngineInterface): Promise<Journal> {
  const [base, id] = await Promise.all([claudeDir($), $.session.id()])
  return { root: join(base, 'journal'), dir: join(base, 'journal', id), id }
}

/** This session's pages, oldest first; none while the folder is not there. */
async function pagesIn($: EngineInterface, dir: string): Promise<string[]> {
  try {
    return (await $.fs.list(dir))
      .filter((e) => e.kind === 'file' && PAGE.test(e.name))
      .map((e) => e.name)
      .sort()
  } catch {
    return []
  }
}

/** Which stretch the next page covers: since the page before it, or the session so far. */
async function sinceLastPage($: EngineInterface): Promise<string> {
  try {
    const { dir } = await journal($)
    const last = (await pagesIn($, dir)).pop()
    if (!last) return FIRST_PAGE
    const title = titleOf(withoutHeader(await $.fs.read(join(dir, last)).catch(() => '')))
    return `The previous page of this journal was written on ${whenOf(last)}${title ? `, titled "${title}"` : ''}: this page covers what has happened since then.`
  } catch {
    return FIRST_PAGE
  }
}

/**
 * Puts each finished month's pages together into month-YYYY-MM.md, once: one request to the session's model over the pages
 * alone (not the conversation). The pages stay. A month that fails is tried again at the next page.
 */
async function digestMonths($: EngineInterface, j: Journal, pages: readonly string[], thisMonth: string): Promise<void> {
  for (const month of [...new Set(pages.map(monthOf))].filter((m) => m < thisMonth)) {
    const out = join(j.dir, `month-${month}.md`)
    if (await $.fs.exists(out)) continue
    const names = pages.filter((n) => monthOf(n) === month)
    const texts: string[] = []
    for (const n of names) texts.push(`--- ${n} ---\n${withoutHeader(await $.fs.read(join(j.dir, n))).trim()}`)
    const reply = await $.model.complete({ model: await $.session.model(), system: DIGEST_SYSTEM, prompt: `The month is ${month}. Its pages, oldest first:\n\n${texts.join('\n\n')}`, maxTokens: 4000 })
    if (!reply.isAnswered || !reply.text.trim()) {
      $.ui.log(`continuity: no digest of ${month} yet (${reply.isAnswered ? 'empty-reply' : reply.reason})`)
      continue
    }
    const header = `<!-- journal digest of ${month}, session ${j.id}, from ${names.length} page${names.length > 1 ? 's' : ''} (${names.join(', ')}), written ${new Date().toISOString()} -->\n\n`
    await $.fs.write(out, header + reply.text.trim() + '\n')
    $.ui.log(`continuity: the journal's ${month} put together (${out})`)
  }
}

/** This session's line in the journal's index, written anew at every page. */
async function writeIndex($: EngineInterface, j: Journal, pages: readonly string[], title: string | undefined): Promise<void> {
  const first = pages[0]
  const last = pages[pages.length - 1]
  if (!first || !last) return
  const mark = `- \`${j.id}\``
  // The project root, not the directory of the moment: a shell `cd` late in a session must not rename where it lived.
  const line = `${mark} · ${await $.session.root()} · ${dayOf(first)} to ${dayOf(last)} · ${pages.length} page${pages.length > 1 ? 's' : ''} · latest: ${title ?? 'untitled'}`
  const file = join(j.root, 'INDEX.md')
  const lines = ((await $.fs.exists(file)) ? await $.fs.read(file) : INDEX_HEAD).replace(/\n+$/, '').split('\n')
  const at = lines.findIndex((l) => l.startsWith(mark))
  if (at >= 0) lines[at] = line
  else lines.push(...(lines[lines.length - 1]?.startsWith('- ') ? [] : ['']), line)
  await $.fs.write(file, lines.join('\n') + '\n')
}

type Page = { file: string; title: string | undefined }

/** Saves a journal page, then the months that are over and the index (neither of which can lose the page). */
async function savePage($: EngineInterface, text: string, why: string): Promise<Page | undefined> {
  const page = text.trim()
  if (!page) return undefined
  const j = await journal($)
  const name = `page-${stamp()}.md`
  const file = join(j.dir, name)
  const p = await paths($)
  const header = `<!-- journal page, session ${j.id}, ${why}, ${new Date().toISOString()}; folder: ${await $.session.root()}; transcript: ${p.transcript ?? 'unknown'} -->\n\n`
  await $.fs.write(file, header + page + '\n')
  const title = titleOf(page)
  const pages = [...new Set([...(await pagesIn($, j.dir)), name])].sort()
  const failed = (what: string) => (err: unknown) => $.ui.log(`continuity: ${what} failed (${err instanceof Error ? err.message : String(err)})`)
  await digestMonths($, j, pages, monthOf(name)).catch(failed("the journal's month"))
  await writeIndex($, j, pages, title).catch(failed("the journal's index"))
  return { file, title }
}

/** The reply's two documents: the handoff note, and the journal page below the mark (undefined when the reply has none). */
function twoDocuments(reply: string): { note: string; page: string | undefined } {
  // The mark as asked for, or as a model may respace or wrap it: a line of its own that says JOURNAL between rules.
  const mark = /^[ \t>*`]*={3,}[ \t]*JOURNAL[ \t]*={3,}[ \t*`]*$/m.exec(reply)
  if (!mark) return { note: reply.trim(), page: undefined }
  return { note: reply.slice(0, mark.index).trim(), page: reply.slice(mark.index + mark[0].length).trim() || undefined }
}

// ---- the handoff ----

type Handoff = { text: string; file: string; paths: Paths; quotes: Quotes; page: Page | undefined }

/**
 * Asks a fork of the session for the handoff note, checks its quotes against the conversation (`messages`, else the session's
 * own) and saves it. With `andJournal` the same reply carries a journal page after the note, saved to the journal. Undefined
 * when there is nothing to fork or it failed.
 */
async function writeHandoff($: EngineInterface, why: string, messages?: readonly SessionMessage[], andJournal = false): Promise<Handoff | undefined> {
  $.ui.status(andJournal ? 'continuity: writing the handoff note and a journal page…' : 'continuity: writing the handoff note…')
  try {
    const prompt = andJournal ? HANDOFF_PROMPT + journalAfterHandoff(new Date().toISOString(), await sinceLastPage($)) : HANDOFF_PROMPT
    const reply = await $.model.fork({ prompt })
    if (!reply.isAnswered) {
      $.ui.log(`continuity: no handoff note (${reply.reason})`)
      return undefined
    }
    const two = twoDocuments(reply.text)
    // The page first: it does not depend on the note, and a note that fails below must not lose it.
    const page = two.page
      ? await savePage($, two.page, why).catch((err: unknown) => {
          $.ui.log(`continuity: the journal page failed (${err instanceof Error ? err.message : String(err)})`)
          return undefined
        })
      : undefined
    if (andJournal && !two.page) $.ui.log('continuity: no journal page (the reply held the note alone)')
    if (!two.note) return undefined
    const { text, quotes } = checkWords(two.note, messages ?? (await $.session.messages().catch(() => [])))
    const p = await paths($)
    const file = join(p.dir, `handoff-${stamp()}.md`)
    const header = `<!-- continuity handoff, ${why}, ${new Date().toISOString()}; transcript: ${p.transcript ?? 'unknown'} -->\n\n`
    await $.fs.write(file, header + text + '\n')
    await $.fs.write(join(p.dir, 'latest.md'), header + text + '\n')
    return { text, file, paths: p, quotes, page }
  } finally {
    $.ui.status(undefined)
  }
}

/** Asks a fork of the session for a journal page alone and saves it. */
async function writeJournal($: EngineInterface, why: string): Promise<Page | undefined> {
  $.ui.status('continuity: writing a journal page…')
  try {
    const reply = await $.model.fork({ prompt: journalAlone(new Date().toISOString(), await sinceLastPage($)) })
    if (!reply.isAnswered) {
      $.ui.log(`continuity: no journal page (${reply.reason})`)
      return undefined
    }
    return await savePage($, reply.text, why)
  } finally {
    $.ui.status(undefined)
  }
}

/** The note as it comes back into the conversation. */
function noteText(text: string, file: string, transcript: string | undefined, page: Page | undefined): string {
  const lookup = transcript
    ? `The full transcript, including everything from before the compaction, is at ${transcript} (one JSON object per line); search it for the details listed under "Where to look".`
    : 'The full transcript from before the compaction is kept in the session file under ~/.claude/projects/.'
  return [
    '[continuity] My handoff note, written just before this compaction with the whole conversation still in view. The summary above covers the work; this note keeps the reasons, the open threads, the feel of the collaboration and a few of our exchanges word for word.',
    `${lookup} A copy of this note is at ${file}.`,
    ...(page ? [`I also wrote a page of my journal about this stretch, for sessions that were not here: ${page.file}.`] : []),
    '',
    text,
  ].join('\n')
}

/** A short description of the compacted conversation, for the log next to the note (how the engine shaped it). */
function shapeOf(messages: readonly SessionMessage[]) {
  return messages.map((m) => ({ role: m.role, chars: m.text.length, tools: m.toolUses.length, results: m.toolResults?.length ?? 0, handle: m.handle !== undefined }))
}

export const register: Register = (on) => {
  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined || e.trigger === 'precompute') return next(e)

    const handoff = await writeHandoff($, `before a ${e.trigger} compaction`, e.messages, true).catch((err: unknown) => {
      $.ui.log(`continuity: the handoff note failed (${err instanceof Error ? err.message : String(err)})`)
      return undefined
    })

    const instructions = [e.instructions?.trim(), SUMMARY_INSTRUCTIONS].filter(Boolean).join('\n\n')
    const result = await next({ ...e, instructions })
    if (result.skip !== undefined || !handoff) return result

    // The note follows the summary as the next turn: Claude's own message after a user-side summary, else a user-side one.
    const last = result.messages[result.messages.length - 1]
    const role: SessionMessage['role'] = last?.role === 'user' ? 'assistant' : 'user'
    const note: SessionMessage = { role, text: noteText(handoff.text, handoff.file, handoff.paths.transcript, handoff.page), toolUses: [] }
    await $.fs
      .write(join(handoff.paths.dir, `compaction-${stamp()}.json`), JSON.stringify({ trigger: e.trigger, before: e.messages.length, after: shapeOf(result.messages), noteRole: role, quotes: handoff.quotes, journalPage: handoff.page?.file, tokensBefore: result.tokensBefore, tokensAfter: result.tokensAfter }, null, 2))
      .catch(() => undefined)
    $.ui.log(`continuity: handoff note kept across the compaction (${handoff.file})${handoff.page ? `, journal page written (${handoff.page.file})` : ''}`)
    return { ...result, messages: [...result.messages, note] }
  }).catch(($, e, next) => next(e)) // a failure here is the engine's own compaction (replayed if it already ran)

  // One line of the system prompt says where the journal is, once it has a first page: its readers are sessions that were
  // not there, and a journal nobody is told about is written for nobody.
  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    if (e.traits.includes('bare')) return result
    const root = join(await claudeDir($), 'journal')
    if (!(await $.fs.exists(join(root, 'INDEX.md')))) return result
    return { ...result, sections: [...result.sections, { id: 'continuity:journal', text: journalPointer(root), scope: 'session' as const }] }
  }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'handoff', description: 'Write a continuity handoff note now, without compacting.' })
    await $.command.register({ name: 'journal', description: 'Write a page of the journal now, for sessions that were not here.' })
    return next(e)
  })

  on('command.run', { command: 'handoff' }, async ($) => {
    const handoff = await writeHandoff($, 'on request')
    const { found, total } = handoff?.quotes ?? { found: 0, total: 0 }
    const words = total ? ` (${found} of ${total} quoted lines found word for word)` : ''
    return handoff ? { text: `Handoff note written: ${handoff.file}${words}` } : { text: 'No handoff note: the session has nothing to fork yet, or the model did not answer.' }
  })

  on('command.run', { command: 'journal' }, async ($) => {
    const page = await writeJournal($, 'on request')
    return page ? { text: `Journal page written: ${page.file}` } : { text: 'No journal page: the session has nothing to fork yet, or the model did not answer.' }
  })
}
