// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/snapshot.ts
// Changed: only the key helpers at the end of the file (HC_KEY_CHARACTER, keyBytes, hcKeyName), exported.

/** The characters hc's `terminal.keys` has a key for (herdr-core crates/herdr-core/src/keys.rs). */
export const HC_KEY_CHARACTER = /^[a-z0-9`\\[\],=\-.';/]$/

function printable(text: string): boolean {
  return [...text].length === 1 && text >= ' ' && text !== '\x7f'
}

/**
 * Unmodified keys whose bytes no keyboard mode a program sets changes (kitty's disambiguate mode,
 * which agents enable, keeps them too). Typed directly: hc's `terminal.keys` holds a key until
 * nobody has typed for ~3 s, which would hold every Enter after a paste.
 */
const STABLE_KEYS: Record<string, string> = { enter: '\r', return: '\r', tab: '\t', backspace: '\x7f' }

/**
 * What a key types, for keys hc's `terminal.keys` is not needed for: one printable character
 * (`x`, `한`, `A`) as itself, Enter, Tab and Backspace, and Alt or Shift on a character hc has no key
 * for (`alt+|`, `shift+plus`) as a terminal sends it, ESC before the character for Alt. null for a
 * key or chord hc encodes in the program's current keyboard modes (`esc`, `ctrl+c`, `alt+x`, `up`):
 * send those through `terminal.keys`.
 */
export function keyBytes(key: string): string | null {
  if (printable(key)) return key
  const name = key.toLowerCase()
  if (Object.hasOwn(STABLE_KEYS, name)) return STABLE_KEYS[name]!
  const parts = key.split('+')
  const last = parts.at(-1)!
  const character = last === 'plus' ? '+' : last
  const mods = parts.slice(0, -1).map((mod) => mod.toLowerCase())
  if (!printable(character) || HC_KEY_CHARACTER.test(character.toLowerCase())) return null
  if (!mods.every((mod) => mod === 'alt' || mod === 'shift')) return null
  return `${mods.includes('alt') ? '\x1b' : ''}${character}`
}

/** A key name as hc's `terminal.keys` names it: lowercase, and `ctrl+` for the `c-` shorthand. */
export function hcKeyName(key: string): string {
  return key.toLowerCase().replace(/^c-/, 'ctrl+')
}
