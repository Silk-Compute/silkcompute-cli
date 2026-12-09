import { applyEdits, findNodeAtLocation, format, modify, parse, parseTree, type FormattingOptions } from 'jsonc-parser'

import { putBack, readText, writeText } from '../files.js'
import type { Model } from '../models.js'

/** Our provider's id in every agent's config. */
export const provider = 'silkcompute'

export const byOutputPrice = (models: Model[]) =>
  [...models].sort((left, right) => (left.price?.output ?? 0) - (right.price?.output ?? 0))

export const smallestContext = (models: Model[]) => Math.min(...models.map((model) => model.context))

const formatting: FormattingOptions = { insertSpaces: true, tabSize: 2, eol: '\n' }

/**
 * Sets or removes one path in a JSONC file's text and lays out only what it
 * wrote, so the user's comments and formatting stay as they were.
 */
export function setJsonc(text: string, path: string[], value: unknown) {
  const next = applyEdits(text, modify(text, path, value, {}))
  if (value === undefined) return next
  // The shortest part of the path that is new, such as "provider" in a file without one.
  const before = parseTree(text)
  const depth = path.findIndex((_, index) => !before || !findNodeAtLocation(before, path.slice(0, index + 1)))
  const node = findNodeAtLocation(parseTree(next)!, path.slice(0, depth === -1 ? path.length : depth + 1))
  const written = node?.parent?.type === 'property' ? node.parent : node
  if (!written) return next
  // From the token before it, so the break after a new comma is laid out too.
  let offset = written.offset
  while (offset > 0 && /[\s,]/.test(next[offset - 1])) offset--
  return applyEdits(next, format(next, { offset, length: written.offset + written.length - offset }, formatting))
}

export function parseJson(text: string | null): Record<string, any> | null {
  if (!text) return null
  const value = parse(text)
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

/** Sets or, with null, removes one line of a .env file. */
export function setEnvLine(file: string, name: string, value: string | null) {
  const text = readText(file)
  if (text === null && value === null) return
  const lines = (text ?? '').split('\n').filter((line) => !line.startsWith(`${name}=`))
  while (lines.length && lines.at(-1) === '') lines.pop()
  if (value !== null) lines.push(`${name}=${value}`)
  if (lines.length) writeText(file, lines.join('\n') + '\n', 0o600)
  else putBack(file, '', true)
}

/**
 * A file's text with LF line breaks for an edit that writes LF, and `back`,
 * which gives a file that was all CRLF, as Windows editors save it, its CRLF
 * again.
 */
export function asLf(text: string | null) {
  const crlf = text !== null && text.includes('\r\n') && !/(^|[^\r])\n/.test(text)
  return {
    text: crlf ? text.replace(/\r\n/g, '\n') : text,
    back: (next: string) => (crlf ? next.replace(/\n/g, '\r\n') : next),
  }
}
