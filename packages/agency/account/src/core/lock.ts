// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/lock.ts.
// Changed: none; the file is as written.
// A deliberately tiny, line-based reader for the root importer of a pnpm lockfile (v9 layout).
// It reads only `importers['.'].{dependencies,optionalDependencies,devDependencies}.<name>.specifier`
// as plain text. It never interprets YAML tags, anchors or flow syntax.

export type DepSection = 'dependencies' | 'optionalDependencies' | 'devDependencies';
export const DEP_SECTIONS: readonly DepSection[] = ['dependencies', 'optionalDependencies', 'devDependencies'];

export interface LockImporter {
  lockfileVersion: string | null;
  sections: Record<DepSection, Record<string, { specifier: string | null; version: string | null }>>;
}

function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith("'") && t.endsWith("'") && t.length >= 2) || (t.startsWith('"') && t.endsWith('"') && t.length >= 2)) {
    return t.slice(1, -1);
  }
  return t;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** Returns null when the lockfile has no recognisable root importer. */
export function readLockImporter(text: string): LockImporter | null {
  const lines = text.split(/\r?\n/);
  const out: LockImporter = {
    lockfileVersion: null,
    sections: { dependencies: {}, optionalDependencies: {}, devDependencies: {} },
  };
  let i = 0;
  let foundImporter = false;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (/^lockfileVersion:/.test(line)) out.lockfileVersion = unquote(line.slice('lockfileVersion:'.length));
    if (/^importers:\s*$/.test(line)) break;
  }
  if (i >= lines.length) return null;
  let section: DepSection | null = null;
  let dep: string | null = null;
  let inRoot = false;
  for (i = i + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const ind = indentOf(line);
    if (ind === 0) break; // next top-level key
    const body = line.trim();
    if (ind === 2) {
      inRoot = /^(?:\.|'\.'|"\.")\s*:\s*(?:\{\})?$/.test(body);
      if (inRoot) foundImporter = true;
      section = null;
      dep = null;
      continue;
    }
    if (!inRoot) continue;
    if (ind === 4) {
      const m = /^([A-Za-z]+):\s*$/.exec(body);
      section = m && (DEP_SECTIONS as readonly string[]).includes(m[1]) ? (m[1] as DepSection) : null;
      dep = null;
      continue;
    }
    if (!section) continue;
    if (ind === 6) {
      const m = /^(.+?):\s*$/.exec(body);
      if (!m) return null;
      dep = unquote(m[1]);
      out.sections[section][dep] = { specifier: null, version: null };
      continue;
    }
    if (ind === 8 && dep) {
      const m = /^(specifier|version):\s*(.*)$/.exec(body);
      if (m) out.sections[section][dep][m[1] as 'specifier' | 'version'] = unquote(m[2]);
    }
  }
  return foundImporter ? out : null;
}

/** Specifier protocols that point at the local filesystem. */
export function localProtocol(spec: string): 'link' | 'file' | null {
  const s = spec.trim();
  if (/^(?:link|portal):/.test(s)) return 'link';
  if (/^file:/.test(s)) return 'file';
  return null;
}
