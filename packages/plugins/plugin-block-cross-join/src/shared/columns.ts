// SPDX-License-Identifier: Apache-2.0

interface Column {
  source: number;
  field: string;
  alias?: string;
  jsonExpand?: string[];
}

// Allocate keys once per configuration, independently of the values present on each page.
export function outputColumns(columns: Column[]) {
  const fields = columns.flatMap(({ source, field, alias, jsonExpand }) => {
    const prefix = source === 0 ? 'primary' : `join${source - 1}`;
    const base = alias || field;
    const keys: Array<string | undefined> = jsonExpand?.length ? jsonExpand : [undefined];
    return keys.map((jsonKey) => ({
      prefix,
      field,
      jsonKey,
      name: jsonKey === undefined ? base : `${base}.${jsonKey}`,
    }));
  });
  const reserved = new Set(fields.map((c) => c.name));
  const used = new Set<string>();
  return fields.map(({ prefix, field, jsonKey, name }) => {
    let key = name;
    if (used.has(key)) {
      const qualified = `${prefix}.${name}`;
      key = qualified;
      for (let i = 2; used.has(key) || reserved.has(key); i++) key = `${qualified}_${i}`;
    }
    used.add(key);
    return { key, input: `${prefix}.${field}`, jsonKey };
  });
}
