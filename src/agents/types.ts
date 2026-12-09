import type { Model } from '../models.js'

export interface Setup {
  models: Model[]
  primary: Model
  key: string
}

export interface Agent {
  id: string
  name: string
  installed(): boolean
  /** Our models are in its config. */
  configured(): boolean
  /** Adds the models; returns the file written and how to start the agent on them. */
  add(setup: Setup): { file: string; start: string }
  remove(): boolean
}
