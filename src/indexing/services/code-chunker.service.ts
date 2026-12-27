import { Injectable } from '@nestjs/common';
import ts from 'typescript';
import { extname } from 'node:path';

const MAX_CHUNK_CHARS = 1200;
const CHUNK_OVERLAP = 150;
const MAX_CHUNK_TOKENS = 512;

@Injectable()
export class CodeChunkerService {
  chunk(source: string, filePath: string): string[] {
    if (!source.trim()) return [];

    const kinds: Record<string, ts.ScriptKind> = {
      '.ts': ts.ScriptKind.TS,
      '.tsx': ts.ScriptKind.TSX,
      '.js': ts.ScriptKind.JS,
      '.jsx': ts.ScriptKind.JSX,
      '.mjs': ts.ScriptKind.JS,
      '.cjs': ts.ScriptKind.JS,
    };
    const kind = kinds[extname(filePath).toLowerCase()];
    if (kind === undefined) return this.splitCharacters(source);

    const file = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, kind);
    const chunks: string[] = [];
    const emit = (start: number, end: number) => {
      chunks.push(...this.splitCharacters(source.slice(start, end)));
    };
    let importStart: number | undefined;
    let importEnd = 0;
    const flushImports = () => {
      if (importStart === undefined) return;
      emit(importStart, importEnd);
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
        emit(statement.getFullStart(), statement.members[0].getFullStart());
        for (const member of statement.members) {
          emit(member.getFullStart(), member.getEnd());
        }
      } else {
        emit(statement.getFullStart(), statement.getEnd());
      }
    }
    flushImports();
    return chunks.length ? chunks : this.splitCharacters(source);
  }

  async limitTokens(
    chunks: string[],
    countTokens: (text: string) => Promise<number>,
  ): Promise<string[]> {
    const result: string[] = [];
    const visit = async (text: string): Promise<void> => {
      if (await countTokens(text) <= MAX_CHUNK_TOKENS) {
        result.push(text);
        return;
      }
      if (text.length < 2) throw new Error('Cannot split chunk within token limit.');
      const middle = Math.floor(text.length / 2);
      const boundary = Math.max(
        text.lastIndexOf('\n', middle),
        text.lastIndexOf(' ', middle),
      );
      let split = boundary >= text.length * 0.25 ? boundary + 1 : middle;
      if (/[\uDC00-\uDFFF]/.test(text[split])) split--;
      if (split <= 0 || split >= text.length) {
        throw new Error('Cannot split chunk within token limit.');
      }
      const left = text.slice(0, split).trim();
      const right = text.slice(split).trim();
      if (left) await visit(left);
      if (right) await visit(right);
    };
    for (const chunk of chunks) await visit(chunk);
    return result;
  }

  private splitCharacters(source: string): string[] {
    const chunks: string[] = [];
    let start = 0;
    while (start < source.length) {
      let end = Math.min(start + MAX_CHUNK_CHARS, source.length);
      if (end < source.length) {
        const boundary = Math.max(
          source.lastIndexOf('\n', end - 1),
          source.lastIndexOf(' ', end - 1),
        );
        if (boundary > start + MAX_CHUNK_CHARS * 0.6) end = boundary + 1;
        if (/[\uD800-\uDBFF]/.test(source[end - 1])) end--;
      }
      const chunk = source.slice(start, end).trim();
      if (chunk) chunks.push(chunk);
      if (end >= source.length) break;
      start = Math.max(end - CHUNK_OVERLAP, start + 1);
      if (/[\uDC00-\uDFFF]/.test(source[start])) start++;
    }
    return chunks;
  }
}
