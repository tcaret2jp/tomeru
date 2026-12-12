const TAG = /^v(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;

/** "v1.2.3" -> [1,2,3], or undefined for anything else (pre-releases are never installed). */
export function parseTag(tag: string): [number, number, number] | undefined {
  const m = TAG.exec(tag);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

export function parseVersion(v: string): [number, number, number] | undefined {
  return parseTag(v.startsWith('v') ? v : `v${v}`);
}

/** Positive when a is newer than b. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) throw new RangeError('not a version');
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}
