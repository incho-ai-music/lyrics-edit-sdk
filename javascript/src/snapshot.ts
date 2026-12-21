/** Wire metadata is JSON. Keep immutable audio data shared across undo points. */
export type Immutable<T> = T extends Blob
  ? T
  : T extends object
    ? { readonly [K in keyof T]: Immutable<T[K]> }
    : T

const owned = new WeakSet<object>()

export function snapshot<T>(value: T): Immutable<T> {
  if (!value || typeof value !== 'object' || value instanceof Blob || owned.has(value))
    return value as Immutable<T>
  const copy = Array.isArray(value)
    ? value.map(snapshot)
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item)]))
  owned.add(copy)
  return Object.freeze(copy) as Immutable<T>
}
