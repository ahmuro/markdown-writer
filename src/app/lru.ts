/**
 * A map that forgets its least recently used entries beyond `max`, for
 * caches that would otherwise grow for as long as the app runs.
 */
export class LruMap<K, V> extends Map<K, V> {
  constructor(readonly max: number) {
    super();
  }
  get(key: K): V | undefined {
    const value = super.get(key);
    if (value !== undefined) {
      super.delete(key);
      super.set(key, value);
    }
    return value;
  }
  set(key: K, value: V): this {
    super.delete(key);
    super.set(key, value);
    if (this.size > this.max) this.delete(this.keys().next().value!);
    return this;
  }
}
