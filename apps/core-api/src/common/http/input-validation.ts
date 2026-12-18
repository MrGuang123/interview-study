import type { ValidationFieldError } from './validation.exception';

export type ValidationResult<T> =
  { ok: true; value: T } | { ok: false; fieldErrors: ValidationFieldError[] };

export type InputParser<T> = (input: unknown) => ValidationResult<T>;

export type StringFieldOptions = {
  minLength: number;
  maxLength: number;
  trim?: boolean;
};

export type IntFieldOptions = {
  min: number;
  max: number;
  defaultValue?: number;
  coerceFromString?: boolean;
};

export type PaginationQuery = {
  page: number;
  limit: number;
};

const integerPattern = /^-?\d+$/;

export function asPlainObject(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return null;
  }

  const prototype: unknown = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) {
    return null;
  }

  return input as Record<string, unknown>;
}

export function findUnknownFields(
  record: Record<string, unknown>,
  allowedFields: readonly string[],
): ValidationFieldError[] {
  const allowed = new Set(allowedFields);
  const errors: ValidationFieldError[] = [];

  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      errors.push({
        field: key,
        code: 'UNKNOWN_FIELD',
        message: 'Field is not allowed',
      });
    }
  }

  return errors;
}

export function readString(
  record: Record<string, unknown>,
  field: string,
  options: StringFieldOptions,
  errors: ValidationFieldError[],
): string | undefined {
  const raw = Object.hasOwn(record, field) ? record[field] : undefined;
  if (raw === undefined) {
    errors.push({ field, code: 'REQUIRED', message: 'Field is required' });
    return undefined;
  }

  if (typeof raw !== 'string') {
    errors.push({ field, code: 'INVALID_TYPE', message: 'Must be a string' });
    return undefined;
  }

  const value = options.trim === false ? raw : raw.trim();
  if (value.length < options.minLength) {
    errors.push({
      field,
      code: 'TOO_SHORT',
      message: `Must be at least ${options.minLength} characters`,
    });
    return undefined;
  }

  if (value.length > options.maxLength) {
    errors.push({
      field,
      code: 'TOO_LONG',
      message: `Must be at most ${options.maxLength} characters`,
    });
    return undefined;
  }

  return value;
}

export function readInt(
  record: Record<string, unknown>,
  field: string,
  options: IntFieldOptions,
  errors: ValidationFieldError[],
): number | undefined {
  const raw = Object.hasOwn(record, field) ? record[field] : undefined;
  if (raw === undefined) {
    if (options.defaultValue !== undefined) {
      return options.defaultValue;
    }
    errors.push({ field, code: 'REQUIRED', message: 'Field is required' });
    return undefined;
  }

  let parsed: number;
  if (typeof raw === 'number') {
    parsed = raw;
  } else if (
    options.coerceFromString === true &&
    typeof raw === 'string' &&
    integerPattern.test(raw)
  ) {
    parsed = Number(raw);
  } else {
    errors.push({
      field,
      code: 'INVALID_TYPE',
      message: 'Must be an integer',
    });
    return undefined;
  }

  if (!Number.isSafeInteger(parsed)) {
    errors.push({
      field,
      code: 'INVALID_TYPE',
      message: 'Must be an integer',
    });
    return undefined;
  }

  if (parsed < options.min || parsed > options.max) {
    errors.push({
      field,
      code: 'OUT_OF_RANGE',
      message: `Must be between ${options.min} and ${options.max}`,
    });
    return undefined;
  }

  return parsed;
}

export function parsePaginationQuery(
  input: unknown,
): ValidationResult<PaginationQuery> {
  const record = asPlainObject(input);
  if (!record) {
    return {
      ok: false,
      fieldErrors: [
        { field: '$root', code: 'INVALID_TYPE', message: 'Expected an object' },
      ],
    };
  }

  const errors = findUnknownFields(record, ['page', 'limit']);
  const page = readInt(
    record,
    'page',
    { min: 1, max: 1000, defaultValue: 1, coerceFromString: true },
    errors,
  );
  const limit = readInt(
    record,
    'limit',
    { min: 1, max: 50, defaultValue: 20, coerceFromString: true },
    errors,
  );

  if (errors.length > 0 || page === undefined || limit === undefined) {
    return { ok: false, fieldErrors: errors };
  }

  return { ok: true, value: { page, limit } };
}
