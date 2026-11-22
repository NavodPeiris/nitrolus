import type { JsonSchema } from '../core/manifest.js';

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const key = (name: string) => (IDENTIFIER.test(name) ? name : JSON.stringify(name));

function union(members: string[]): string {
  const unique = [...new Set(members)];
  return unique.length === 1 ? unique[0] : unique.join(' | ');
}

/**
 * A TypeScript type for the JSON Schema subset zod produces: objects,
 * arrays, tuples, enums, consts, unions, nullables and primitives. Anything
 * else becomes `unknown`, never a wrong type.
 */
export function jsonSchemaToTs(schema: JsonSchema | boolean, indent = ''): string {
  if (schema === true || schema === undefined) return 'unknown';
  if (schema === false) return 'never';

  if ('const' in schema) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum))
    return union(schema.enum.map((value) => JSON.stringify(value)));

  const variants = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined;
  if (variants) return union(variants.map((v) => jsonSchemaToTs(v, indent)));
  if (Array.isArray(schema.allOf))
    return (schema.allOf as JsonSchema[])
      .map((v) => jsonSchemaToTs(v, indent))
      .join(' & ');

  const type = schema.type;
  if (Array.isArray(type))
    return union(type.map((t) => jsonSchemaToTs({ ...schema, type: t }, indent)));

  switch (type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      if (Array.isArray(schema.prefixItems))
        return `[${(schema.prefixItems as JsonSchema[])
          .map((item) => jsonSchemaToTs(item, indent))
          .join(', ')}]`;
      const item = jsonSchemaToTs(schema.items as JsonSchema, indent);
      return /[|&]/.test(item) ? `Array<${item}>` : `${item}[]`;
    }
    case 'object': {
      const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
      const required = new Set((schema.required ?? []) as string[]);
      const inner = `${indent}  `;
      const lines = Object.entries(properties).map(([name, property]) => {
        const doc = property.description
          ? `${inner}/** ${String(property.description).replace(/\*\//g, '*\\/')} */\n`
          : '';
        const optional = required.has(name) ? '' : '?';
        return `${doc}${inner}${key(name)}${optional}: ${jsonSchemaToTs(property, inner)};`;
      });
      const extra = schema.additionalProperties;
      if (extra && typeof extra === 'object')
        lines.push(`${inner}[key: string]: ${jsonSchemaToTs(extra as JsonSchema, inner)};`);
      else if (extra === true || (extra === undefined && !lines.length))
        lines.push(`${inner}[key: string]: unknown;`);
      return lines.length ? `{\n${lines.join('\n')}\n${indent}}` : '{}';
    }
    default:
      return 'unknown';
  }
}
