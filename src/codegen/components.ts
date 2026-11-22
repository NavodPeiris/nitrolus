import type TS from 'typescript';
import type { JsonSchema } from '../core/manifest.js';

/** App components the model may render, with their props as JSON Schema. */
export interface ComponentCatalog {
  version: 1;
  components: Record<string, { description?: string; props: JsonSchema }>;
}

const SKIPPED_TYPES = new Set(['ReactNode', 'ReactElement', 'Element', 'ReactPortal', 'CSSProperties', 'Ref', 'RefObject']);

/**
 * Reads exported React components tagged `@nitrolus.render` and turns their
 * props type into JSON Schema, so the model can render them through a
 * `renderTool`. Functions, React nodes and refs are left out: the model
 * can't write them.
 *
 * ```tsx
 * /** @nitrolus.render A step-by-step learning roadmap *\/
 * export function RoadmapCard(props: { title: string; steps: RoadmapStep[] }) { … }
 * ```
 */
export function extractComponents(ts: typeof TS, files: readonly string[]): ComponentCatalog {
  const program = ts.createProgram([...files], {
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  const checker = program.getTypeChecker();
  const wanted = new Set(files.map((file) => file.replaceAll('\\', '/').toLowerCase()));
  const components: ComponentCatalog['components'] = {};

  const tagOf = (node: TS.Node) => {
    for (const tag of ts.getJSDocTags(node)) {
      const comment = typeof tag.comment === 'string' ? tag.comment : ts.getTextOfJSDocComment(tag.comment) ?? '';
      // `@nitrolus.render text` parses as tag `nitrolus` with comment `.render text`.
      if (tag.tagName.text === 'nitrolus' && comment.startsWith('.render')) return comment.slice(7).trim();
      if (tag.tagName.text === 'render') return comment.trim();
    }
    return undefined;
  };

  const schemaOf = (type: TS.Type, depth: number, seen: Set<TS.Type>): JsonSchema | undefined => {
    if (depth > 8 || seen.has(type)) return {};
    const flags = type.flags;
    if (flags & ts.TypeFlags.Any || flags & ts.TypeFlags.Unknown) return {};
    if (flags & ts.TypeFlags.StringLiteral) return { type: 'string', const: (type as TS.StringLiteralType).value };
    if (flags & ts.TypeFlags.NumberLiteral) return { type: 'number', const: (type as TS.NumberLiteralType).value };
    if (flags & ts.TypeFlags.BooleanLiteral) return { type: 'boolean', const: checker.typeToString(type) === 'true' };
    if (flags & ts.TypeFlags.String) return { type: 'string' };
    if (flags & ts.TypeFlags.Number) return { type: 'number' };
    if (flags & ts.TypeFlags.Boolean) return { type: 'boolean' };
    if (flags & ts.TypeFlags.Null) return { type: 'null' };
    if (type.isUnion()) {
      const members = type.types.filter((member) => !(member.flags & ts.TypeFlags.Undefined));
      if (members.every((member) => member.flags & ts.TypeFlags.BooleanLiteral)) return { type: 'boolean' };
      if (members.every((member) => member.flags & ts.TypeFlags.StringLiteral))
        return { type: 'string', enum: members.map((member) => (member as TS.StringLiteralType).value) };
      const schemas = members.map((member) => schemaOf(member, depth + 1, seen)).filter((s): s is JsonSchema => !!s);
      if (!schemas.length) return undefined; // only callbacks or React nodes
      return schemas.length === 1 ? schemas[0] : { anyOf: schemas };
    }
    const name = type.getSymbol()?.getName() ?? type.aliasSymbol?.getName();
    if (name && SKIPPED_TYPES.has(name)) return undefined;
    if (name === 'Date') return { type: 'string', format: 'date-time' };
    if (type.getCallSignatures().length) return undefined; // callbacks
    if (checker.isArrayType(type)) {
      const [item] = checker.getTypeArguments(type as TS.TypeReference);
      return { type: 'array', items: (item && schemaOf(item, depth + 1, seen)) ?? {} };
    }
    if (checker.isTupleType(type)) {
      const items = checker.getTypeArguments(type as TS.TypeReference).map((item) => schemaOf(item, depth + 1, seen) ?? {});
      return { type: 'array', prefixItems: items, minItems: items.length, maxItems: items.length };
    }
    if (flags & ts.TypeFlags.Object) {
      const next = new Set(seen).add(type);
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const property of checker.getPropertiesOfType(type)) {
        if (property.getName() === 'children' || property.getName() === 'key') continue;
        const declaration = property.valueDeclaration ?? property.declarations?.[0];
        const propertyType = declaration ? checker.getTypeOfSymbolAtLocation(property, declaration) : checker.getDeclaredTypeOfSymbol(property);
        const schema = schemaOf(propertyType, depth + 1, next);
        if (!schema) continue;
        const description = ts.displayPartsToString(property.getDocumentationComment(checker));
        properties[property.getName()] = description ? { ...schema, description } : schema;
        if (!(property.flags & ts.SymbolFlags.Optional)) required.push(property.getName());
      }
      const index = checker.getIndexInfoOfType(type, ts.IndexKind.String);
      return {
        type: 'object',
        properties,
        ...(required.length && { required }),
        additionalProperties: index ? (schemaOf(index.type, depth + 1, next) ?? {}) : false,
      };
    }
    return {};
  };

  const add = (name: string, node: TS.Node, parameter: TS.ParameterDeclaration | undefined) => {
    const tagged = tagOf(node);
    if (tagged === undefined) return;
    const props = parameter ? schemaOf(checker.getTypeAtLocation(parameter), 0, new Set()) : { type: 'object', properties: {} };
    const docs = ts
      .getJSDocCommentsAndTags(node)
      .filter(ts.isJSDoc)
      .map((doc) => (typeof doc.comment === 'string' ? doc.comment : ts.getTextOfJSDocComment(doc.comment) ?? ''))
      .join(' ')
      .trim();
    components[name] = { ...((tagged || docs) && { description: tagged || docs }), props: props ?? {} };
  };

  for (const source of program.getSourceFiles()) {
    if (!wanted.has(source.fileName.replaceAll('\\', '/').toLowerCase())) continue;
    ts.forEachChild(source, (node) => {
      const exported = ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!exported) return;
      if (ts.isFunctionDeclaration(node) && node.name) add(node.name.text, node, node.parameters[0]);
      if (ts.isVariableStatement(node))
        for (const declaration of node.declarationList.declarations) {
          const init = declaration.initializer;
          if (ts.isIdentifier(declaration.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)))
            add(declaration.name.text, node, init.parameters[0]);
        }
    });
  }
  return { version: 1, components };
}
