/**
 * Whether Queek's own pipeline is checking one of its own themes. The answer is read from the caller's options before
 * any theme code runs (a theme's `theme.config.ts` and `manifest.ts` execute in this process while the context loads)
 * and kept in a table the theme cannot reach: not on `context.env`, which inherits from `Object.prototype`, and read
 * through functions captured when this module loaded, so a theme that patches `Object`, `WeakMap` or the prototypes
 * cannot change it.
 */
const marks = new WeakMap<object, boolean>();
const setMark = WeakMap.prototype.set.bind(marks);
const getMark = WeakMap.prototype.get.bind(marks);
const describe = Object.getOwnPropertyDescriptor;

/** True only for an own data property `firstParty: true` on the caller's `env`; an inherited value or a getter never counts. */
export function firstPartyOption(env: object | undefined): boolean {
  const descriptor = env ? describe(env, 'firstParty') : undefined;
  return descriptor !== undefined && descriptor.value === true;
}

export function markFirstParty(context: object, firstParty: boolean): void {
  setMark(context, firstParty);
}

export function isFirstParty(context: object): boolean {
  return getMark(context) === true;
}

/**
 * Whether the context was loaded from an upload (`loadUploadContext`). Set by the loader, never read from the theme:
 * an upload's `liquid.ts` is never read, and its CSS is every stylesheet it ships.
 */
const uploads = new WeakMap<object, boolean>();
const setUpload = WeakMap.prototype.set.bind(uploads);
const getUpload = WeakMap.prototype.get.bind(uploads);

export function markUpload(context: object): void {
  setUpload(context, true);
}

export function isUpload(context: object): boolean {
  return getUpload(context) === true;
}
