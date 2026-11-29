// SPDX-License-Identifier: Apache-2.0

export interface SeekFilterOptions {
  nullableFields?: ReadonlySet<string>;
  dialect?: string;
}

function isNullsFirst(descending: boolean, dialect?: string): boolean {
  if (dialect === 'mssql') {
    return !descending;
  }
  return false;
}

function buildAdvanceCondition(
  name: string,
  descending: boolean,
  currentValue: unknown,
  options?: SeekFilterOptions,
): Record<string, unknown> | null {
  const operator = descending ? '$lt' : '$gt';
  if (!options) {
    if (currentValue === null) return null;
    return { [name]: { [operator]: currentValue } };
  }

  const nullable = options.nullableFields?.has(name) ?? false;
  const nullsFirst = isNullsFirst(descending, options.dialect);

  if (currentValue === null) {
    return nullsFirst ? { [name]: { $ne: null } } : null;
  }

  if (nullable && !nullsFirst) {
    return { $or: [{ [name]: { [operator]: currentValue } }, { [name]: null }] };
  }

  return { [name]: { [operator]: currentValue } };
}

export function buildSeekFilter(
  filter: Record<string, unknown>,
  sort: string[],
  values: unknown[],
  options?: SeekFilterOptions,
): Record<string, unknown> {
  if (!values.length) return filter;
  const clauses: Record<string, unknown>[] = [];

  sort.forEach((field, index) => {
    const name = field.replace(/^[+-]/, '');
    const descending = field.startsWith('-');
    const advance = buildAdvanceCondition(name, descending, values[index], options);
    if (!advance) return;

    const equalFields = sort.slice(0, index).map((previous, equalIndex) => {
      const prevName = previous.replace(/^[+-]/, '');
      const prevVal = values[equalIndex];
      return prevVal === null ? { [prevName]: null } : { [prevName]: { $eq: prevVal } };
    });
    clauses.push({ $and: [...equalFields, advance] });
  });

  if (!clauses.length) return filter;
  return { $and: [filter, { $or: clauses }] };
}
