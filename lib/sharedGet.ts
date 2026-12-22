// One request per URL however many hooks ask for it. After a save the request in
// flight may have read the database too early, so drop(url) makes the next get()
// ask again — and whoever still waits on the old request gets the new answer,
// so an old response can never overwrite a newer one. subscribe() hears every
// new answer, whoever asked, so two places on a screen never disagree.

export function createSharedGet(fetcher: <T>(url: string) => Promise<T>) {
  const inflight = new Map<string, Promise<unknown>>();
  const newest = new Map<string, Promise<unknown>>();
  const listeners = new Map<string, Set<(data: unknown) => void>>();

  function request(url: string): Promise<unknown> {
    const pending = inflight.get(url);
    if (pending) return pending;
    const p: Promise<unknown> = fetcher<unknown>(url).finally(() => {
      // Only clear our own entry; drop() may already have replaced it.
      if (inflight.get(url) === p) inflight.delete(url);
    });
    inflight.set(url, p);
    newest.set(url, p);
    p.then(
      (data) => {
        if (newest.get(url) === p) listeners.get(url)?.forEach((fn) => fn(data));
      },
      () => {} // The one who asked hears about the error.
    );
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
    /** Call `fn` with every new answer for `url`. Returns the way to stop. */
    subscribe<T>(url: string, fn: (data: T) => void): () => void {
      const set = listeners.get(url) ?? new Set();
      listeners.set(url, set);
      set.add(fn as (data: unknown) => void);
      return () => void set.delete(fn as (data: unknown) => void);
    },
    /** Forget what is in flight for one URL, or for all of them. */
    drop(url?: string) {
      if (url === undefined) inflight.clear();
      else inflight.delete(url);
    },
  };
}
