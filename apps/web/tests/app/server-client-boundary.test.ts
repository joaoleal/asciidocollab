import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const SOURCE_ROOT = path.resolve(__dirname, '../../src');

/**
 * Parses a source file.
 *
 * @param file - Absolute path.
 * @returns Its syntax tree.
 */
function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/**
 * Tells whether a module starts a client boundary.
 *
 * @param source - The parsed module.
 * @returns True when its first statement is the `use client` directive.
 */
function isClientModule(source: ts.SourceFile): boolean {
  const [first] = source.statements;
  return first !== undefined && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use client';
}

/**
 * Finds the app's own file an import names.
 *
 * @param importer - The importing file.
 * @param specifier - The import's module specifier.
 * @returns The absolute path, or null for a package or a stylesheet.
 */
function resolveModule(importer: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = path.join(SOURCE_ROOT, specifier.slice(2));
  else if (specifier.startsWith('.')) base = path.resolve(path.dirname(importer), specifier);
  else return null;
  const candidates = [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * Lists the values a server module calls, or reads into, although a client module exports them. Next.js
 * gives the server a reference there, which may only be rendered or passed on.
 *
 * @param source - The parsed server module.
 * @param clientNames - The names it imports from client modules.
 * @returns Each offending use, as written.
 */
function misusedClientValues(source: ts.SourceFile, clientNames: ReadonlySet<string>): string[] {
  const misused: string[] = [];
  const visit = (node: ts.Node): void => {
    const used = ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isPropertyAccessExpression(node) ? node.expression : null;
    const isTag = node.parent !== undefined && (ts.isJsxOpeningLikeElement(node.parent) || ts.isJsxClosingElement(node.parent));
    if (used !== null && ts.isIdentifier(used) && clientNames.has(used.text) && !isTag) misused.push(node.getText(source).split('\n', 1)[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return misused;
}

/**
 * Walks the modules the server runs, from every route file up to the first client module on each path.
 *
 * @returns Each offending use, with its file.
 */
function serverMisuses(): string[] {
  const pending = globSync('app/**/{page,layout,not-found,loading,route,template,default}.{ts,tsx}', { cwd: SOURCE_ROOT }).map((file) =>
    path.join(SOURCE_ROOT, file),
  );
  expect(pending.length).toBeGreaterThan(0);
  const seen = new Set<string>();
  const found: string[] = [];
  while (pending.length > 0) {
    const file = pending.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    const source = parse(file);
    if (isClientModule(source)) continue;
    const clientNames = new Set<string>();
    for (const statement of source.statements) {
      const specifier = ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) ? statement.moduleSpecifier : undefined;
      if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
      const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
      if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const target = resolveModule(file, specifier.text);
      if (target === null) continue;
      if (!isClientModule(parse(target))) {
        pending.push(target);
        continue;
      }
      if (clause?.name !== undefined) clientNames.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) if (!element.isTypeOnly) clientNames.add(element.name.text);
      }
    }
    for (const use of misusedClientValues(source, clientNames)) found.push(`${path.relative(SOURCE_ROOT, file)}: ${use}`);
  }
  return found;
}

describe('server components and client modules', () => {
  it('never call a function, or read into a value, that a client module exports', () => {
    expect(serverMisuses()).toEqual([]);
  });
});
