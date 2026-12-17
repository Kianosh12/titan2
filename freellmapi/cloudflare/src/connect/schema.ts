/**
 * Storm Connect — JSON-schema validation for connector arguments and outputs.
 *
 * A deliberately small subset (object/array/string/number/integer/boolean/
 * null, required, properties, items, enum, additionalProperties) — enough to
 * reject a malformed action before it reaches a provider and to check that a
 * response really is shaped like the capability promised.
 *
 * Validation returns every problem with its path instead of the first one, so
 * a model can fix its call in one round.
 */

export interface SchemaProblem {
  path: string;
  message: string;
}

export interface SchemaValidation {
  ok: boolean;
  errors: SchemaProblem[];
}

type Schema = Record<string, unknown>;

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function check(schema: Schema | undefined, value: unknown, path: string, errors: SchemaProblem[], depth: number): void {
  if (!schema || depth > 12) return;
  const expected = typeof schema.type === 'string' ? schema.type : undefined;
  if (expected && expected !== 'any') {
    const actual = typeName(value);
    const matchesType =
      expected === actual ||
      (expected === 'number' && actual === 'number') ||
      (expected === 'integer' && typeof value === 'number' && Number.isInteger(value));
    if (!matchesType) {
      errors.push({ path, message: `expected ${expected}, got ${actual}` });
      return;
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => entry === value)) {
    errors.push({ path, message: `must be one of ${JSON.stringify(schema.enum)}` });
  }

  if (typeof schema.type === 'string' && schema.type === 'object') {
    const record = value as Record<string, unknown>;
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    for (const key of required) {
      if (!(key in record)) errors.push({ path: path ? `${path}.${key}` : key, message: 'is required' });
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in properties)) errors.push({ path: path ? `${path}.${key}` : key, message: 'is not allowed' });
      }
    }
    for (const [key, sub] of Object.entries(properties)) {
      if (key in record) check(sub, record[key], path ? `${path}.${key}` : key, errors, depth + 1);
    }
  }

  if (typeof schema.type === 'string' && schema.type === 'array') {
    const items = schema.items as Schema | undefined;
    if (!items) return;
    (value as unknown[]).forEach((entry, index) => {
      check(items, entry, `${path}[${index}]`, errors, depth + 1);
    });
  }
}

/** Validates `value` against `schema`; an absent schema accepts anything. */
export function validateAgainstSchema(schema: Record<string, unknown> | undefined | null, value: unknown): SchemaValidation {
  const errors: SchemaProblem[] = [];
  if (schema) check(schema as Schema, value, '', errors, 0);
  return { ok: errors.length === 0, errors };
}
