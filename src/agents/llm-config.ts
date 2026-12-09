import { apiUrl, type Model } from '../models.js'
import { provider } from './shared.js'

// LLM's extra-openai-models.yaml is a list the user may have written by hand,
// and `llm openai endpoint add` appends to it. Ours go in one marked block at
// its end, so nothing else in the file changes. The block ends without a line
// break when the file did, so taking it out puts the file back byte for byte.
// Line breaks follow the file's own, since LLM writes CRLF on Windows.

const begin = '# >>> silkcompute >>>'
const end = '# <<< silkcompute <<<'

/** LLM's id for one of our models. */
export const llmName = (model: Model) => `${provider}/${model.id}`

/** The name our key has in LLM's keys.json, which api_key_name points to. */
export const keyName = provider

export function modelEntries(models: Model[]) {
  return models.flatMap((model) => [
    `- model_id: ${JSON.stringify(llmName(model))} # ${model.label}`,
    `  model_name: ${JSON.stringify(model.id)}`,
    `  api_base: ${JSON.stringify(`${apiUrl}/v1`)}`,
    `  api_key_name: ${keyName}`,
    '  supports_tools: true',
    ...(model.images ? ['  vision: true'] : []),
    // Lets -o reasoning_effort be set; LLM sends it as reasoning_effort.
    ...(model.efforts.length ? ['  reasoning: true'] : []),
  ])
}

function find(text: string) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  let from = 0
  if (!text.startsWith(begin + eol)) {
    const at = text.indexOf(eol + begin + eol)
    if (at === -1) return null
    from = at + eol.length
  }
  const close = text.indexOf(eol + end, from)
  if (close === -1) return null
  let to = close + eol.length + end.length
  if (text.startsWith(eol, to)) to += eol.length
  return { from, to, eol }
}

/** Whether the text holds our block. */
export const hasBlock = (text: string) => find(text) !== null

/** The text without our block. */
export function withoutBlock(text: string) {
  const at = find(text)
  if (!at) return text
  // Ending the file without a line break means we added the one before it.
  const ownBreak = at.to === text.length && !text.endsWith('\n') && at.from > 0
  return text.slice(0, ownBreak ? at.from - at.eol.length : at.from) + text.slice(at.to)
}

/** The text with our block holding these lines: in place, or added at the end. */
export function withBlock(text: string, lines: string[]) {
  const at = find(text)
  const eol = at?.eol ?? (text.includes('\r\n') ? '\r\n' : '\n')
  const block = [begin, ...lines, end].join(eol)
  if (at) return text.slice(0, at.from) + block + (text.slice(at.from, at.to).endsWith('\n') ? eol : '') + text.slice(at.to)
  if (text === '' || text.endsWith('\n')) return text + block + eol
  return text + eol + block
}
