import { isUuid } from '../shared/ids';
import { parseTimestamp } from '../shared/time';
import { validationError } from './errors';

// Input validation. A schema turns an unknown value into a typed one or
// throws 400 `validation_error`. Messages name the field and the rule and
// never quote the value (it may be a password or a card number).
//
//   const body = v.object({
//     title: v.string({ min: 1, max: 200 }),
//     description: v.optional(v.string({ max: 10_000 }), ''),
//     quantity: v.int({ min: 1, max: 1_000_000 }),
//   });
//
// `v.object` is strict: a key that is not in the shape is a 400 (D2).

export interface Schema<T> {
  parse(value: unknown, path: string): T;
  /** True when the key may be left out of an object. */
  readonly isOptional?: boolean;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

function fail(path: string, rule: string): never {
  throw validationError(`${path} ${rule}`);
}

function countCodePoints(value: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < value.length) i += 1;
    count += 1;
  }
  return count;
}

/** True for text PostgreSQL can store: well-formed Unicode with no NUL character. */
export function isStorableText(value: string): boolean {
  return !value.includes('\u0000') && value.isWellFormed();
}

export interface StringRules {
  /** Fewest characters (Unicode code points). Default 0. */
  min?: number;
  /** Most characters (Unicode code points). Always required. */
  max: number;
  pattern?: RegExp;
  /** How to describe the pattern in the error message. */
  patternHint?: string;
}

function string(rules: StringRules): Schema<string> {
  const min = rules.min ?? 0;
  return {
    parse(value, path) {
      if (typeof value !== 'string') fail(path, 'must be a string');
      // A UTF-16 string has at most two units per code point.
      if (value.length > rules.max * 2) fail(path, `must be at most ${rules.max} characters`);
      if (!isStorableText(value)) fail(path, 'contains characters that are not allowed');
      const length = countCodePoints(value);
      if (length < min) {
        fail(path, min === 1 ? 'must not be empty' : `must be at least ${min} characters`);
      }
      if (length > rules.max) fail(path, `must be at most ${rules.max} characters`);
      if (rules.pattern && !rules.pattern.test(value)) {
        fail(path, rules.patternHint ?? 'has an invalid format');
      }
      return value;
    },
  };
}

// Printable ASCII only, one "@". The domain is one or more labels of
// letters, digits and hyphens (not at either end of a label) separated by
// single dots, with at least one dot. Letters outside
// ASCII are refused because their upper and lower case forms do not always
// pair up one to one (three sigmas, a dotted capital I that grows when
// lower-cased), so "the same address in another case" would have no single
// answer. Within ASCII, lower-casing is exact and keeps the length.
const DOMAIN_LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?';
const EMAIL_PATTERN = new RegExp(`^[\\x21-\\x3f\\x41-\\x7e]+@${DOMAIN_LABEL}(?:\\.${DOMAIN_LABEL})+$`);

/**
 * An email address, lower-cased (D4). Nothing is trimmed; at most 254
 * characters (D11); ASCII only, so one address has exactly one stored form.
 */
function email(): Schema<string> {
  const text = string({ min: 3, max: 254 });
  return {
    parse(value, path) {
      const raw = text.parse(value, path);
      if (!EMAIL_PATTERN.test(raw)) fail(path, 'must be an email address in ASCII characters');
      return raw.toLowerCase();
    },
  };
}

export interface IntRules {
  min: number;
  max: number;
}

/** A JSON number that is a whole number within the range. Strings are not accepted. */
function int(rules: IntRules): Schema<number> {
  return {
    parse(value, path) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(path, 'must be a whole number');
      if (value < rules.min || value > rules.max) fail(path, `must be between ${rules.min} and ${rules.max}`);
      return value;
    },
  };
}

function boolean(): Schema<boolean> {
  return {
    parse(value, path) {
      if (typeof value !== 'boolean') fail(path, 'must be true or false');
      return value;
    },
  };
}

function oneOf<const T extends readonly string[]>(values: T): Schema<T[number]> {
  return {
    parse(value, path) {
      if (typeof value !== 'string' || !values.includes(value)) {
        fail(path, `must be one of: ${values.join(', ')}`);
      }
      return value as T[number];
    },
  };
}

/** A resource id named in a body. Returned lower-cased. */
function uuid(): Schema<string> {
  return {
    parse(value, path) {
      if (!isUuid(value)) fail(path, 'must be an id');
      return value.toLowerCase();
    },
  };
}

/** A timestamp with `Z` or an offset (D3). Returned as a Date in whole seconds. */
function timestamp(): Schema<Date> {
  return {
    parse(value, path) {
      const parsed = parseTimestamp(value);
      if (!parsed) fail(path, 'must be a timestamp such as 2027-03-14T15:00:00Z');
      return parsed;
    },
  };
}

export interface ArrayRules {
  min?: number;
  /** Most items. Always required. */
  max: number;
}

function array<T>(item: Schema<T>, rules: ArrayRules): Schema<T[]> {
  const min = rules.min ?? 0;
  return {
    parse(value, path) {
      if (!Array.isArray(value)) fail(path, 'must be a list');
      if (value.length < min) fail(path, min === 1 ? 'must not be empty' : `must have at least ${min} items`);
      if (value.length > rules.max) fail(path, `must have at most ${rules.max} items`);
      return value.map((entry, index) => item.parse(entry, `${path}[${index}]`));
    },
  };
}

type Shape = Record<string, Schema<unknown>>;
type ObjectOf<S extends Shape> = { [K in keyof S]: Infer<S[K]> };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectWith<S extends Shape>(shape: S, strict: boolean): Schema<ObjectOf<S>> {
  const keys = Object.keys(shape);
  return {
    parse(value, path) {
      if (!isPlainObject(value)) fail(path === '' ? 'The body' : path, 'must be an object');
      const prefix = path === '' ? '' : `${path}.`;
      if (strict) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(shape, key)) {
            throw validationError(`${prefix}${key.slice(0, 60)} is not a known field`);
          }
        }
      }
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        const schema = shape[key] as Schema<unknown>;
        const present = Object.hasOwn(value, key) && value[key] !== undefined;
        if (!present && !schema.isOptional) fail(`${prefix}${key}`, 'is required');
        out[key] = schema.parse(present ? value[key] : undefined, `${prefix}${key}`);
      }
      return out as ObjectOf<S>;
    },
  };
}

/** A JSON object with exactly these keys. An unknown key is a 400. */
function object<S extends Shape>(shape: S): Schema<ObjectOf<S>> {
  return objectWith(shape, true);
}

/** A query string: the named parameters are validated, unknown ones are ignored (D2). */
function query<S extends Shape>(shape: S): Schema<ObjectOf<S>> {
  return objectWith(shape, false);
}

/** The key may be left out. Without a default the value is then `undefined`. */
function optional<T>(schema: Schema<T>): Schema<T | undefined>;
function optional<T>(schema: Schema<T>, defaultValue: T): Schema<T>;
function optional<T>(schema: Schema<T>, defaultValue?: T): Schema<T | undefined> {
  return {
    isOptional: true,
    parse(value, path) {
      if (value === undefined) return defaultValue;
      return schema.parse(value, path);
    },
  };
}

/** JSON `null` is accepted and returned as `null`. */
function nullable<T>(schema: Schema<T>): Schema<T | null> {
  return {
    isOptional: schema.isOptional,
    parse(value, path) {
      if (value === null) return null;
      return schema.parse(value, path);
    },
  };
}

/**
 * For the two add-member routes only (D1a). The body must be an object and
 * the one field that names a user must be well formed (400 otherwise); the
 * rest of the body is not checked yet. The handler looks the user up first
 * (404), and only then parses `raw` with the route's full schema (400).
 */
function namedFirst<T>(field: string, schema: Schema<T>): Schema<{ named: T; raw: unknown }> {
  return {
    parse(value, path) {
      if (!isPlainObject(value)) fail(path === '' ? 'The body' : path, 'must be an object');
      return { named: schema.parse((value as Record<string, unknown>)[field], field), raw: value };
    },
  };
}

/**
 * A rule the helpers above do not cover. `check` returns the parsed value
 * or calls `reject(rule)` to answer 400 `validation_error`.
 */
function custom<T>(check: (value: unknown, reject: (rule: string) => never) => T): Schema<T> {
  return {
    parse(value, path) {
      return check(value, (rule) => fail(path, rule));
    },
  };
}

export const v = {
  string,
  email,
  int,
  boolean,
  oneOf,
  uuid,
  timestamp,
  array,
  object,
  query,
  optional,
  nullable,
  custom,
  namedFirst,
};
