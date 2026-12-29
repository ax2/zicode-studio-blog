// Bound both memory and simultaneous object requests. Wait for in-flight workers
// before cleaning up the stage directory or reporting cancellation.
export async function parallel(items, work, signal, count = 4) {
  const controller = new AbortController();
  const group = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  let cursor = 0;
  async function consume() {
    while (cursor < items.length) {
      group.throwIfAborted();
      const item = items[cursor++];
      try { await work(item, group); }
      catch (error) { controller.abort(error); throw error; }
    }
  }
  await Promise.allSettled(Array.from({ length: count }, consume));
  group.throwIfAborted();
}
