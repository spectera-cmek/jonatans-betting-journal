// One request per URL however many hooks ask for it. After a save the request in
// flight may have read the database too early, so drop(url) makes the next get()
// ask again — and whoever still waits on the old request gets the new answer,
// so an old response can never overwrite a newer one.

export function createSharedGet(fetcher: <T>(url: string) => Promise<T>) {
  const inflight = new Map<string, Promise<unknown>>();
  const newest = new Map<string, Promise<unknown>>();

  function request(url: string): Promise<unknown> {
    const pending = inflight.get(url);
    if (pending) return pending;
    const p: Promise<unknown> = fetcher<unknown>(url).finally(() => {
      // Only clear our own entry; drop() may already have replaced it.
      if (inflight.get(url) === p) inflight.delete(url);
    });
    inflight.set(url, p);
    newest.set(url, p);
    return p;
  }

  async function get<T>(url: string): Promise<T> {
    let p = request(url);
    for (;;) {
      try {
        const data = await p;
        if (newest.get(url) === p) return data as T;
      } catch (cause) {
        if (newest.get(url) === p) throw cause;
      }
      p = newest.get(url)!;
    }
  }

  return {
    get,
    /** Forget what is in flight for one URL, or for all of them. */
    drop(url?: string) {
      if (url === undefined) inflight.clear();
      else inflight.delete(url);
    },
  };
}
