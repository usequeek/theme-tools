import { createHash } from 'node:crypto';

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * Parse results kept by the bytes they were parsed from, so a check that runs again on a theme with one file edited
 * parses that file alone. In memory only (a parse tree is not data to store); the incremental check sweeps what the
 * last run did not use, so it holds one copy of each file of the current tree.
 */
export class ParseMemo {
  private readonly entries = new Map<string, unknown>();
  private used = new Set<string>();

  /** The parse of `source` under `kind` (the parser and its options): kept from before, else computed. */
  get<T>(kind: string, source: string, compute: () => T): T {
    const key = `${kind}\0${sha256(source)}`;
    this.used.add(key);
    if (this.entries.has(key)) return this.entries.get(key) as T;
    const value = compute();
    this.entries.set(key, value);
    return value;
  }

  /** Forget what the run just ended did not read. */
  sweep(): void {
    for (const key of this.entries.keys()) if (!this.used.has(key)) this.entries.delete(key);
    this.used = new Set();
  }

  get size(): number {
    return this.entries.size;
  }
}

const memos = new WeakMap<object, ParseMemo>();

/** Make the rules parse through `memo` for this check run. */
export function useParseMemo(context: object, memo: ParseMemo): void {
  memos.set(context, memo);
}

export const parseMemoOf = (context: object): ParseMemo | undefined => memos.get(context);

/** `compute()`, through the context's memo when it has one. */
export function memoized<T>(memo: ParseMemo | undefined, kind: string, source: string, compute: () => T): T {
  return memo ? memo.get(kind, source, compute) : compute();
}
