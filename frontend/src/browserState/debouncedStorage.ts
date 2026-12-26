/** Writes the latest value after a short pause. A refused write is reported and kept for the next flush. */
export class DebouncedStorageWriter<T> {
  private pending: string | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private lastWritten: string | undefined

  constructor(
    private readonly storage: Pick<Storage, 'setItem'>,
    private readonly key: string,
    private readonly delay = 120,
  ) {}

  schedule(value: T) {
    this.pending = JSON.stringify(value)
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), this.delay)
  }

  flush() {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    const pending = this.pending
    if (pending === undefined) return
    if (pending !== this.lastWritten) {
      try {
        this.storage.setItem(this.key, pending)
      } catch (error) {
        console.warn(`Browser storage refused "${this.key}".`, error)
        return
      }
      this.lastWritten = pending
    }
    this.pending = undefined
  }

  dispose() {
    this.flush()
  }
}
