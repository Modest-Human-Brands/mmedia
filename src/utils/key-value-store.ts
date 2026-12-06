/** The state of the iii engine, by scope and key. */
export interface KeyValueStore {
  get<T = unknown>(scope: string, key: string): Promise<T | null | undefined>
  set(scope: string, key: string, value: unknown): Promise<unknown>
  delete(scope: string, key: string): Promise<unknown>
}
