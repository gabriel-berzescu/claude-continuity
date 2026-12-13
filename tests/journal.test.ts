import { expect, test } from 'claude-code/testing'
import type { On, SessionMessage } from 'claude-code'

// The journal: a page written in the same reply as the handoff note, below a mark; an index of sessions; a digest of each
// finished month. As in continuity.test.ts these hooks stand for the engine, here with a small file system in memory.

const NOTE = '## Where we are\nPlanning a picnic.\n\n## Decisions and why\n- The lake: the park is being reseeded.'
const PAGE = '# A picnic at the lake\n2026-06-01, the picnic plan, with Sam (a friend).\n\n## What happened\nSam asked for a picnic; we chose the lake.'
const MARK = '=====JOURNAL====='
const SUMMARY: SessionMessage = { role: 'user', text: 'This session is being continued... (summary)', toolUses: [] }
const CHAT: SessionMessage[] = [
  { role: 'user', text: 'Plan a picnic: the lake, not the park (it is being reseeded).', toolUses: [] },
  { role: 'assistant', text: 'The lake it is.', toolUses: [] },
]

const slashes = (p: string) => p.replace(/\\/g, '/')
const JOURNAL = 'C:/Users/T/.claude/journal'
const stampOf = (d: Date) => d.toISOString().replace(/[:.]/g, '-')
const pageName = (d: Date) => `page-${stampOf(d)}.md`
const lastMonth = () => {
  const now = new Date()
  return [3, 17].map((day) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, day, 9, 30)))
}

function engine(on: On, reply: string, seed: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(seed))
  const forks: string[] = []
  const completions: { model: string; system: string; prompt: string }[] = []
  on('session.id', () => ({ value: 'sess-1' }))
  // a shell `cd` has moved the session's directory; its project root is still where it started
  on('session.cwd', () => ({ value: 'C:\\work\\demo\\elsewhere' }))
  on('session.root', () => ({ value: 'C:\\work\\demo' }))
  on('session.model', () => ({ value: 'claude-test-1' }))
  on('session.messages', () => ({ value: CHAT }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:\\Users\\T' : undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
    on('fs.exists', (_, e) => ({ value: files.has(slashes(e.path)) || slashes(e.path).endsWith('/.claude/projects/C--work-demo/sess-1.jsonl') }))
  on('fs.list', (_, e) => {
    const dir = slashes(e.path ?? '').replace(/\/+$/, '') + '/'
    const names = [...files.keys()].filter((p) => p.startsWith(dir) && !p.slice(dir.length).includes('/')).map((p) => p.slice(dir.length))
    return { value: names.map((name) => ({ name, kind: 'file' as const, size: files.get(dir + name)?.length ?? 0, mtimeMs: 0, isLink: false })) }
  })
  on('fs.read', (_, e) => ({ value: files.get(slashes(e.path)) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(slashes(e.path), e.text)
    return { value: undefined }
  })
  on('model.fork', (_, e) => {
    forks.push(e.prompt)
    return { value: { isAnswered: true, text: reply, usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }
  })
  on('model.complete', (_, e) => {
    completions.push({ model: String(e.model), system: String(e.system), prompt: String(e.prompt) })
    return { value: { isAnswered: true, text: '# Last month: a picnic planned\nA digest.', usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }
  })
  on('session.compact', () => ({ messages: [SUMMARY] }))
  const pages = () => [...files.keys()].filter((p) => /\/journal\/sess-1\/page-.*\.md$/.test(p)).sort()
  return { files, forks, completions, pages }
}

test('a compaction writes a journal page from the same reply, below the mark, and lists the session', async ($, on) => {
  const { files, forks, pages } = engine(on, `${NOTE}\n\n${MARK}\n\n${PAGE}`)

  const result = await $.session.compact({ trigger: 'auto', messages: CHAT })

  // one request for both documents, and the page is told it is the first
  expect(forks.length).toBe(1)
  expect(forks[0]).toContain('## Where we are')
  expect(forks[0]).toContain(`a line holding only ${MARK}`)
  expect(forks[0]).toContain("This is the first page of this session's journal")

  // the note comes back without the page, and says where the page is
  const note = result.messages?.[1]?.text ?? ''
  expect(note).toContain(NOTE)
  expect(note).not.toContain('A picnic at the lake')
  expect(note).not.toContain(MARK)
  expect(note).toContain('I also wrote a page of my journal about this stretch')
  expect(note).toContain('C:\\Users\\T\\.claude\\journal\\sess-1\\page-')

  // the page, with where it came from above it
  expect(pages().length).toBe(1)
  const page = files.get(pages()[0]!) ?? ''
  expect(page.startsWith('<!-- journal page, session sess-1, before a auto compaction, ')).toBe(true)
  expect(page).toContain('folder: C:\\work\\demo; transcript: C:\\Users\\T\\.claude\\projects\\C--work-demo\\sess-1.jsonl -->')
  expect(page).toContain(PAGE)
  expect(page).not.toContain('## Where we are')

  // the handoff note is saved without the page
  expect(files.get('C:/Users/T/.claude/continuity/sess-1/latest.md')).not.toContain('A picnic at the lake')

  // the index names the session, its folder, its days and its latest title
  const index = files.get(`${JOURNAL}/INDEX.md`) ?? ''
  const day = new Date().toISOString().slice(0, 10)
  expect(index.startsWith('# Journal\n')).toBe(true)
  expect(index).toContain(`- \`sess-1\` · C:\\work\\demo · ${day} to ${day} · 1 page · latest: A picnic at the lake`)
})

test('a later page is told when the one before it was written, and the index keeps one line a session', async ($, on) => {
  const earlier = new Date(Date.now() - 3 * 3600_000)
  const { files, forks, pages } = engine(on, `${NOTE}\n${MARK}\n${PAGE}`, {
    [`${JOURNAL}/sess-1/${pageName(earlier)}`]: '<!-- journal page, session sess-1 -->\n\n# The park turned down\nText.',
    [`${JOURNAL}/INDEX.md`]: '# Journal\n\nKept by sessions.\n\n- `other` · C:\\elsewhere · 2026-01-02 to 2026-01-03 · 2 pages · latest: Something else\n- `sess-1` · C:\\work\\demo · old line\n',
  })

  await $.session.compact({ trigger: 'manual', messages: CHAT })

  expect(forks[0]).toContain(`The previous page of this journal was written on ${earlier.toISOString().slice(0, 10)} at ${earlier.toISOString().slice(11, 16)} UTC, titled "The park turned down"`)
  expect(forks[0]).not.toContain('This is the first page')
  expect(pages().length).toBe(2)
  const index = files.get(`${JOURNAL}/INDEX.md`) ?? ''
  expect(index).toContain('- `other` · C:\\elsewhere · 2026-01-02 to 2026-01-03 · 2 pages · latest: Something else')
  expect(index).toContain('· 2 pages · latest: A picnic at the lake')
  expect(index).not.toContain('old line')
  expect(index.split('\n').filter((l) => l.startsWith('- `sess-1`')).length).toBe(1)
})

test('a finished month is put together once, from its pages alone, and the pages stay', async ($, on) => {
  const [a, b] = lastMonth() as [Date, Date]
  const month = a.toISOString().slice(0, 7)
  const { files, completions, pages } = engine(on, `${NOTE}\n${MARK}\n${PAGE}`, {
    [`${JOURNAL}/sess-1/${pageName(a)}`]: '<!-- journal page, session sess-1, x -->\n\n# First days\nWe began.',
    [`${JOURNAL}/sess-1/${pageName(b)}`]: '<!-- journal page, session sess-1, y -->\n\n# The middle\nWe went on.',
    [`${JOURNAL}/other-session/${pageName(a)}`]: '# Not ours\nAnother session.',
  })

  await $.session.compact({ trigger: 'auto', messages: CHAT })

  expect(completions.length).toBe(1)
  expect(completions[0]?.model).toBe('claude-test-1')
  expect(completions[0]?.system).toContain('one month of your own journal')
  expect(completions[0]?.prompt).toContain(`The month is ${month}.`)
  expect(completions[0]?.prompt).toContain('# First days\nWe began.')
  expect(completions[0]?.prompt).toContain('# The middle\nWe went on.')
  expect(completions[0]?.prompt).not.toContain('journal page, session') // the pages' own headers are left out
  expect(completions[0]?.prompt).not.toContain('Not ours') // never across sessions
  expect(completions[0]?.prompt).not.toContain('A picnic at the lake') // this month is not over

  const digest = files.get(`${JOURNAL}/sess-1/month-${month}.md`) ?? ''
  expect(digest.startsWith(`<!-- journal digest of ${month}, session sess-1, from 2 pages (`)).toBe(true)
  expect(digest).toContain('# Last month: a picnic planned')
  expect(pages().length).toBe(3)

  // the next compaction finds the digest there and asks for none
  await $.session.compact({ trigger: 'auto', messages: CHAT })
  expect(completions.length).toBe(1)
  expect(pages().length).toBe(4)
})

test('the mark is found when the model respaces it or sets it in bold', async ($, on) => {
  const { pages } = engine(on, `${NOTE}\n\n**===== JOURNAL =====**\n\n${PAGE}`)

  const result = await $.session.compact({ trigger: 'auto', messages: CHAT })

  expect(pages().length).toBe(1)
  expect(result.messages?.[1]?.text).not.toContain('JOURNAL')
  expect(result.messages?.[1]?.text).not.toContain('A picnic at the lake')
})

test('a reply that holds the note alone gives the note alone', async ($, on) => {
  const { files, pages } = engine(on, NOTE)

  const result = await $.session.compact({ trigger: 'auto', messages: CHAT })

  expect(result.messages?.[1]?.text).toContain(NOTE)
  expect(result.messages?.[1]?.text).not.toContain('journal')
  expect(pages().length).toBe(0)
  expect(files.has(`${JOURNAL}/INDEX.md`)).toBe(false)
})

test('/journal writes a page on request, and /handoff still asks for the note alone', async ($, on) => {
  const { forks, pages } = engine(on, PAGE)
  const run = (command: string) => $.command.run({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })

  const { text } = await run('journal')

  expect(text).toContain('Journal page written: C:\\Users\\T\\.claude\\journal\\sess-1\\page-')
  expect(forks[0]?.startsWith('Set the work aside for a moment. A page of your journal.')).toBe(true)
  expect(forks[0]).not.toContain('## Where we are')
  expect(pages().length).toBe(1)

  await run('handoff')
  expect(forks[1]).not.toContain(MARK)
  expect(pages().length).toBe(1)
})

test('the system prompt says where the journal is, once it has an index', async ($, on) => {
  const { files } = engine(on, NOTE)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude Code.', scope: 'shared' as const }] }))
  const compose = () => $.prompt.compose({ model: 'claude-test-1', promptModel: 'claude-test-1', surfaces: [], tools: [], outputStyle: null, traits: [] })

  expect((await compose()).sections.map((s) => s.id)).toEqual(['intro'])

  files.set(`${JOURNAL}/INDEX.md`, '# Journal\n')
  const { sections } = await compose()
  expect(sections.map((s) => s.id)).toEqual(['intro', 'continuity:journal'])
  expect(sections[1]?.scope).toBe('session')
  expect(sections[1]?.text).toContain('C:\\Users\\T\\.claude\\journal: INDEX.md lists the sessions')
})
