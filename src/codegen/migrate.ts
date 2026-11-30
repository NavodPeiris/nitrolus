import type * as TS from 'typescript';

export interface MigrateResult {
  text: string;
  /** How many tools were rewritten. */
  tools: number;
  /** What needs a person: line and what to check. */
  notes: { line: number; message: string }[];
}

const RENAMED: Record<string, string> = { inputSchema: 'input', outputSchema: 'output', needsApproval: 'approval' };

/**
 * Rewrites the AI SDK's `tool({ ... })` definitions in one file as
 * `defineTool`s: each gets its `name` (from its key or variable),
 * `inputSchema` becomes `input`, `outputSchema` `output`, `needsApproval`
 * `approval`, `abortSignal` in `execute`'s options becomes `signal`, and the
 * imports follow. What can't be moved safely is left with a TODO and listed
 * in `notes`.
 */
export function migrateSource(ts: typeof TS, fileName: string, text: string, { importFrom = 'nitrolus' }: { importFrom?: string } = {}): MigrateResult {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const edits: { start: number; end: number; text: string }[] = [];
  const notes: MigrateResult['notes'] = [];
  const lineOf = (node: TS.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  // The local name `tool` is bound to, from `import { tool } from 'ai'`.
  let toolName: string | undefined;
  let aiImport: TS.ImportDeclaration | undefined;
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== 'ai') continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const found = bindings.elements.find((element) => (element.propertyName ?? element.name).text === 'tool');
    if (found) {
      toolName = found.name.text;
      aiImport = statement;
    }
  }
  if (!toolName || !aiImport) return { text, tools: 0, notes };

  let tools = 0;
  let inObject = false;
  const visit = (node: TS.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === toolName && node.arguments.length === 1) {
      const [config] = node.arguments;
      const parent = node.parent;
      const name =
        ts.isPropertyAssignment(parent) && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name))
          ? parent.name.text
          : ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
            ? parent.name.text
            : undefined;
      if (!config || !ts.isObjectLiteralExpression(config)) {
        notes.push({ line: lineOf(node), message: 'tool() is called with something other than an object literal: rewrite it by hand' });
      } else {
        tools++;
        if (ts.isPropertyAssignment(parent)) inObject = true;
        edits.push({ start: node.expression.getStart(source), end: node.expression.getEnd(), text: 'defineTool' });
        const keys = new Set(config.properties.map((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : '')));
        if (!keys.has('name')) {
          const open = config.getStart(source) + 1;
          if (!name) notes.push({ line: lineOf(node), message: 'the tool has no key or variable to name it by: set its name' });
          edits.push({ start: open, end: open, text: ` name: ${JSON.stringify(name ?? 'TODO-name')},` });
        }
        if (!keys.has('execute'))
          notes.push({
            line: lineOf(node),
            message: `${name ?? 'a tool'} has no execute: it's now a question the user answers. Add execution: 'client' if the browser runs it (onToolCall), and a handler in useAssistant({ clientTools })`,
          });
        for (const property of config.properties) {
          const key = property.name && ts.isIdentifier(property.name) ? property.name.text : undefined;
          if (!key) continue;
          if (RENAMED[key]) {
            if (ts.isShorthandPropertyAssignment(property)) edits.push({ start: property.getStart(source), end: property.getEnd(), text: `${RENAMED[key]}: ${key}` });
            else edits.push({ start: property.name!.getStart(source), end: property.name!.getEnd(), text: RENAMED[key] });
          }
          const fn =
            ts.isPropertyAssignment(property) && (ts.isArrowFunction(property.initializer) || ts.isFunctionExpression(property.initializer))
              ? property.initializer
              : ts.isMethodDeclaration(property)
                ? property
                : undefined;
          if (key === 'needsApproval' && fn && fn.parameters.length > 1)
            notes.push({ line: lineOf(property), message: "approval's second argument is now the tool's context, not { toolCallId, messages }" });
          if (key === 'execute' && fn && fn.parameters[1]) {
            const options = fn.parameters[1].name;
            if (ts.isObjectBindingPattern(options)) {
              for (const element of options.elements) {
                const prop = (element.propertyName ?? element.name) as TS.Identifier;
                if (prop.text !== 'abortSignal') continue;
                if (element.propertyName) edits.push({ start: prop.getStart(source), end: prop.getEnd(), text: 'signal' });
                else edits.push({ start: element.name.getStart(source), end: element.name.getEnd(), text: 'signal: abortSignal' });
              }
            } else if (ts.isIdentifier(options)) {
              const uses = (node: TS.Node): void => {
                if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === options.text && node.name.text === 'abortSignal')
                  edits.push({ start: node.name.getStart(source), end: node.name.getEnd(), text: 'signal' });
                ts.forEachChild(node, uses);
              };
              if (fn.body) uses(fn.body);
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  if (tools) {
    // `tool` leaves the 'ai' import; `defineTool` comes from nitrolus.
    const bindings = aiImport.importClause!.namedBindings as TS.NamedImports;
    const rest = bindings.elements.filter((element) => element.name.text !== toolName);
    const defaultName = aiImport.importClause!.name?.text;
    const replacement =
      rest.length || defaultName
        ? `import ${[defaultName, rest.length ? `{ ${rest.map((element) => element.getText(source)).join(', ')} }` : undefined].filter(Boolean).join(', ')} from 'ai';\n`
        : '';
    edits.push({ start: aiImport.getStart(source), end: aiImport.getEnd() + (text[aiImport.getEnd()] === '\n' ? 1 : 0), text: `${replacement}import { defineTool } from '${importFrom}';\n` });
    if (inObject)
      notes.push({ line: 1, message: 'createChat takes tools as an array: pass Object.values(yourTools) (or list them), not an object' });
  }

  let out = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return { text: out, tools, notes };
}
