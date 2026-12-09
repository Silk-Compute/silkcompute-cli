// The models come from the API with the user's key, so a new model shows up
// the next time someone runs the CLI, with no new release.

declare const VERSION: string

export const apiUrl = (process.env.SILKCOMPUTE_API_URL ?? 'https://api.silkcompute.com').replace(/\/+$/, '')
export const keysUrl = 'https://platform.silkcompute.com/api-keys'

/** The model agents start on, unless the user names another. */
export const defaultModelId = 'deepseek-v4.1-flash-1017-uncensored'

export interface Model {
  id: string
  /** The name pickers show, "(standard)" added for an original. */
  label: string
  uncensored: boolean
  context: number
  maxOutput: number
  /** reasoning_effort values, "none" included; empty without the setting. */
  efforts: string[]
  images: boolean
  /** The key's own prices, USD per 1M tokens. */
  price?: { input: number; cachedInput: number; output: number }
}

export interface Catalog {
  uncensored: Model[]
  /** The vendors' original models, refusals and all. */
  standard: Model[]
}

export class KeyRejected extends Error {}

interface ListedModel {
  id: string
  context_length?: number
  max_completion_tokens?: number
  reasoning_efforts?: string[]
  pricing?: { prompt?: string; completion?: string; input_cache_read?: string }
}

interface CodexModel {
  slug: string
  display_name?: string
  visibility?: string
  input_modalities?: string[]
}

async function get<T>(path: string, key: string): Promise<T> {
  const response = await fetch(apiUrl + path, {
    headers: { Authorization: `Bearer ${key}`, 'User-Agent': `silkcompute-cli/${VERSION}` },
    signal: AbortSignal.timeout(20_000),
  })
  if (response.status === 401 || response.status === 403) throw new KeyRejected('That API key was not accepted.')
  if (!response.ok) throw new Error(`Could not reach Silk Compute (HTTP ${response.status}). Try again in a minute.`)
  return (await response.json()) as T
}

/** Every model the key can use now, split into uncensored and standard. */
export async function fetchCatalog(key: string): Promise<Catalog> {
  const [list, codex] = await Promise.all([
    get<{ data: ListedModel[] }>('/models', key),
    get<{ models: CodexModel[] }>('/codex/models', key),
  ])
  const details = new Map(codex.models.map((model) => [model.slug, model]))
  const models = list.data.flatMap((entry) => {
    const detail = details.get(entry.id)
    // Not served right now, or a kind that is neither uncensored nor an original (cyber).
    if (!detail || detail.visibility === 'hide' || entry.id.endsWith('-cyber')) return []
    return [toModel(entry, detail)]
  })
  const uncensored = models.filter((model) => model.uncensored)
  const names = new Set(uncensored.map((model) => model.label))
  const standard = models
    .filter((model) => !model.uncensored)
    .map((model) => ({ ...model, label: names.has(model.label) ? `${model.label} (standard)` : model.label }))
  return { uncensored, standard }
}

function toModel(entry: ListedModel, detail: CodexModel): Model {
  const perMillion = (value?: string) => Math.round(Number(value ?? 0) * 1e6 * 1e6) / 1e6
  return {
    id: entry.id,
    label: readableName(detail.display_name ?? entry.id),
    uncensored: entry.id.endsWith('-uncensored'),
    context: entry.context_length ?? 131_072,
    maxOutput: entry.max_completion_tokens ?? 32_768,
    efforts: entry.reasoning_efforts ?? [],
    images: detail.input_modalities?.includes('image') ?? false,
    price: entry.pricing
      ? {
          input: perMillion(entry.pricing.prompt),
          cachedInput: perMillion(entry.pricing.input_cache_read),
          output: perMillion(entry.pricing.completion),
        }
      : undefined,
  }
}

/**
 * "Kimi-K3.1-Pro-uncensored" reads "Kimi K3.1 Pro", and "GLM-5.3-Flash"
 * keeps its first dash: "GLM-5.3 Flash".
 */
export function readableName(name: string) {
  const parts = name.replace(/[-_ ]uncensored$/i, '').split(/[-_ ]/).filter(Boolean)
  return parts
    .map((part, index) => {
      if (index === 0) return part
      return (/^[A-Z]+$/.test(parts[index - 1]) && /^\d/.test(part) ? '-' : ' ') + part
    })
    .join('')
}
