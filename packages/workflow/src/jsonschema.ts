// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/workflow/jsonschema.ts
// Changed (factory-floor F2): the validator cache is an LRU bounded to VALIDATOR_CACHE_CAP entries.
/**
 * JSON Schema handling for structured agent() output.
 *
 * Two layers:
 *  1. `preflightSchema`: the checks the harness makes before it spawns anything
 *     (root must be `type: "object"`; every `required` name must be in
 *     `properties`, or the schema is unsatisfiable). A failure here is a
 *     programming error in the script, so agent() THROWS, it does not return null.
 *  2. `compileValidator`: ajv (draft 2020-12 dialect, non-strict so real
 *     scripts' annotation keywords pass) used to validate every structured
 *     result a backend returns. A mismatch is retried by the interpreter.
 */
import { Ajv } from "ajv";

export class SchemaPreflightError extends Error {
  override readonly name = "SchemaPreflightError";
}

type Json = Record<string, unknown>;

export function preflightSchema(schema: unknown): void {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new SchemaPreflightError("agent(): opts.schema must be a JSON Schema object");
  }
  const s = schema as Json;
  if (s.type !== "object") throw new SchemaPreflightError("agent(): schema root must be { type: 'object' }");
  const props = (s.properties ?? {}) as Json;
  const req = Array.isArray(s.required) ? (s.required as unknown[]) : [];
  const missing = req.filter((r) => typeof r !== "string" || !(r in props));
  if (missing.length) {
    throw new SchemaPreflightError(`agent(): unsatisfiable schema, required not in properties: ${missing.join(", ")}`);
  }
  // Compile here, at the call site: a schema ajv cannot compile is a programming
  // error, and must throw BEFORE the call takes a key, a journal line or a
  // backend attempt (it used to throw only after the first attempt had run).
  try {
    compileValidator(s);
  } catch (e) {
    throw new SchemaPreflightError(`agent(): invalid schema: ${(e as Error).message}`);
  }
}

export interface Validator {
  (value: unknown): { ok: true } | { ok: false; errors: string[] };
}

/** A Map that keeps at most `cap` entries, evicting the least recently read or written. */
export class LruMap<K, V> {
  readonly cap: number;
  private readonly entries = new Map<K, V>();
  constructor(cap: number) {
    if (!(Number.isSafeInteger(cap) && cap >= 1)) throw new RangeError("LruMap: cap must be a positive integer");
    this.cap = cap;
  }
  get(key: K): V | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key) as V;
    // A Map iterates in insertion order: re-inserting makes this entry the most recent.
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }
  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.cap) this.entries.delete(this.entries.keys().next().value as K);
  }
  get size(): number {
    return this.entries.size;
  }
}

/** How many compiled validators the process keeps (factory-floor: the cache was unbounded). */
export const VALIDATOR_CACHE_CAP = 64;

/**
 * Validators cached by the schema's JSON text, one Ajv instance per distinct
 * schema. One shared instance registers every `$id` it compiles, so the SECOND
 * agent() call with a schema carrying `$id` threw "schema with key or id ...
 * already exists" (MEASURED, test/edges.test.ts). Every call's opts arrive as a
 * fresh object (JSON across the realm boundary), so an object-identity cache
 * never hit either. The cache is module-level, so it outlives a run and a remount
 * of the workflow Source: it is bounded, least recently used out first. An
 * evicted schema only costs a recompile on its next use.
 */
export const validatorCache = new LruMap<string, Validator>(VALIDATOR_CACHE_CAP);

export function compileValidator(schema: object): Validator {
  const text = JSON.stringify(schema);
  const hit = validatorCache.get(text);
  if (hit) return hit;
  const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
  // Parsing the text detaches any foreign-realm prototypes.
  const fn = ajv.compile(JSON.parse(text));
  const v: Validator = (value) => {
    if (fn(value)) return { ok: true };
    return {
      ok: false,
      errors: (fn.errors ?? []).map((e) => `${e.instancePath || "$"} ${e.message ?? "invalid"}`),
    };
  };
  validatorCache.set(text, v);
  return v;
}
