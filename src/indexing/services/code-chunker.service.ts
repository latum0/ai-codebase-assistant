import { Injectable } from '@nestjs/common';
import ts from 'typescript';
import { extname } from 'node:path';

const MAX_CHUNK_CHARS = 1200;
const CHUNK_OVERLAP = 150;
const MAX_CHUNK_TOKENS = 512;

export type ChunkStrategy = 'ast' | 'character';
export type SymbolKind =
  | 'class'
  | 'method'
  | 'constructor'
  | 'property'
  | 'function'
  | 'interface'
  | 'type'
  | 'enum'
  | 'statement';

export interface CodeChunk {
  content: string;
  startLine: number;
  endLine: number;
  strategy: ChunkStrategy;
  symbolName?: string;
  symbolType?: SymbolKind;
  className?: string;
}

@Injectable()
export class CodeChunkerService {
  async limitTokens(
    chunks: CodeChunk[],
    countTokens: (chunk: CodeChunk) => Promise<number>,
  ): Promise<CodeChunk[]> {
    const limited: CodeChunk[] = [];
    const visit = async (chunk: CodeChunk): Promise<void> => {
      if (await countTokens(chunk) <= MAX_CHUNK_TOKENS) {
        limited.push(chunk);
        return;
      }
      const text = chunk.content;
      if (text.length < 2) throw new Error('Chunk metadata exceeds the token budget.');
      const middle = Math.floor(text.length / 2);
      const boundary = Math.max(
        text.lastIndexOf('\n', middle),
        text.lastIndexOf(' ', middle),
      );
      let split = boundary >= text.length * 0.25 ? boundary + 1 : middle;
      if (/[\uDC00-\uDFFF]/.test(text[split])) split--;
      if (split <= 0 || split >= text.length) {
        throw new Error('Cannot split chunk within the token budget.');
      }
      const slice = (start: number, end: number): CodeChunk | undefined => {
        const raw = text.slice(start, end);
        const content = raw.trim();
        if (!content) return undefined;
        const offset = start + raw.length - raw.trimStart().length;
        const startLine = chunk.startLine + (text.slice(0, offset).match(/\n/g)?.length ?? 0);
        const endLine = startLine + (content.match(/\n/g)?.length ?? 0);
        return { ...chunk, content, startLine, endLine };
      };
      const left = slice(0, split);
      const right = slice(split, text.length);
      if (left) await visit(left);
      if (right) await visit(right);
    };
    for (const chunk of chunks) await visit(chunk);
    return limited;
  }

  chunk(source: string, filePath: string): CodeChunk[] {
    if (!source.trim()) return [];

    const extension = extname(filePath).toLowerCase();
    const scriptKinds: Record<string, ts.ScriptKind> = {
      '.ts': ts.ScriptKind.TS,
      '.tsx': ts.ScriptKind.TSX,
      '.js': ts.ScriptKind.JS,
      '.jsx': ts.ScriptKind.JSX,
      '.mjs': ts.ScriptKind.JS,
      '.cjs': ts.ScriptKind.JS,
    };
    const scriptKind = scriptKinds[extension];
    if (scriptKind === undefined) return this.fallback(source);

    const file = ts.createSourceFile(
      filePath,
      source,
      ts.ScriptTarget.Latest,
      true,
      scriptKind,
    );
    if (file.statements.length === 0) return this.fallback(source);

    const chunks: CodeChunk[] = [];
    const emit = (
      start: number,
      end: number,
      metadata: Pick<CodeChunk, 'symbolName' | 'symbolType' | 'className'>,
    ) => {
      this.splitRange(source, start, end, 'ast', metadata, chunks, (offset) =>
        file.getLineAndCharacterOfPosition(offset).line + 1,
      );
    };

    // Group adjacent imports so each import does not require an embedding call.
    let importStart: number | undefined;
    let importEnd = 0;
    const flushImports = () => {
      if (importStart === undefined) return;
      emit(importStart, importEnd, { symbolType: 'statement' });
      importStart = undefined;
    };

    for (const statement of file.statements) {
      if (ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) {
        importStart ??= statement.getFullStart();
        importEnd = statement.getEnd();
        continue;
      }
      flushImports();

      if (ts.isClassDeclaration(statement) && statement.members.length > 0) {
        const className = statement.name?.text;
        const start = statement.getFullStart();
        const firstMember = statement.members[0];
        // Keep the class declaration and decorators available as their own chunk.
        emit(start, firstMember.getFullStart(), {
          symbolName: className,
          symbolType: 'class',
          className,
        });
        for (const member of statement.members) {
          let symbolType: SymbolKind = ts.isPropertyDeclaration(member)
            ? 'property'
            : 'statement';
          if (ts.isMethodDeclaration(member) ||
              ts.isGetAccessorDeclaration(member) ||
              ts.isSetAccessorDeclaration(member)) {
            symbolType = 'method';
          } else if (ts.isConstructorDeclaration(member)) {
            symbolType = 'constructor';
          }
          const symbolName = ts.isConstructorDeclaration(member)
            ? 'constructor'
            : member.name?.getText(file);
          emit(member.getFullStart(), member.getEnd(), {
            symbolName,
            symbolType,
            className,
          });
        }
        continue;
      }

      let symbolType: SymbolKind = 'statement';
      let symbolName: string | undefined;
      if (ts.isFunctionDeclaration(statement)) {
        symbolType = 'function';
        symbolName = statement.name?.text;
      } else if (ts.isClassDeclaration(statement)) {
        symbolType = 'class';
        symbolName = statement.name?.text;
      } else if (ts.isInterfaceDeclaration(statement)) {
        symbolType = 'interface';
        symbolName = statement.name.text;
      } else if (ts.isTypeAliasDeclaration(statement)) {
        symbolType = 'type';
        symbolName = statement.name.text;
      } else if (ts.isEnumDeclaration(statement)) {
        symbolType = 'enum';
        symbolName = statement.name.text;
      } else if (ts.isVariableStatement(statement)) {
        const declarations = statement.declarationList.declarations;
        if (declarations.length === 1 && ts.isIdentifier(declarations[0].name)) {
          symbolName = declarations[0].name.text;
          const initializer = declarations[0].initializer;
          if (initializer && (ts.isArrowFunction(initializer) ||
              ts.isFunctionExpression(initializer))) {
            symbolType = 'function';
          }
        }
      }
      emit(statement.getFullStart(), statement.getEnd(), {
        symbolName,
        symbolType,
      });
    }
    flushImports();
    return chunks.length ? chunks : this.fallback(source);
  }

  private fallback(source: string): CodeChunk[] {
    const lineStarts = [0];
    for (let i = 0; i < source.length; i++) {
      if (source[i] === '\n') lineStarts.push(i + 1);
    }
    const lineAt = (offset: number) => {
      let low = 0;
      let high = lineStarts.length;
      while (low + 1 < high) {
        const middle = Math.floor((low + high) / 2);
        if (lineStarts[middle] <= offset) low = middle;
        else high = middle;
      }
      return low + 1;
    };
    const chunks: CodeChunk[] = [];
    this.splitRange(source, 0, source.length, 'character', {}, chunks, lineAt);
    return chunks;
  }

  private splitRange(
    source: string,
    rangeStart: number,
    rangeEnd: number,
    strategy: ChunkStrategy,
    metadata: Pick<CodeChunk, 'symbolName' | 'symbolType' | 'className'>,
    chunks: CodeChunk[],
    lineAt: (offset: number) => number,
  ): void {
    let start = rangeStart;
    while (start < rangeEnd) {
      let end = Math.min(start + MAX_CHUNK_CHARS, rangeEnd);
      if (end < rangeEnd) {
        const newline = source.lastIndexOf('\n', end - 1);
        const space = source.lastIndexOf(' ', end - 1);
        const boundary = Math.max(newline, space);
        if (boundary > start + MAX_CHUNK_CHARS * 0.6) end = boundary + 1;
        // Avoid splitting a UTF-16 surrogate pair at the boundary.
        if (end > start && /[\uD800-\uDBFF]/.test(source[end - 1])) end--;
      }
      const raw = source.slice(start, end);
      const content = raw.trim();
      if (content) {
        const contentStart = start + raw.length - raw.trimStart().length;
        chunks.push({
          ...metadata,
          content,
          strategy,
          startLine: lineAt(contentStart),
          endLine: lineAt(contentStart + content.length - 1),
        });
      }
      if (end >= rangeEnd) break;
      start = Math.max(end - CHUNK_OVERLAP, start + 1);
      if (/[\uDC00-\uDFFF]/.test(source[start])) start++;
    }
  }
}
