import { Injectable } from '@nestjs/common';
import { IndexedChunk } from '../../indexing/entities/indexed-chunk.entity.js';

const RRF_K = 60;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

@Injectable()
export class HybridSearchService {
  rank(
    chunks: IndexedChunk[],
    similarities: (number | null)[],
    query: string,
    limit: number,
  ): { chunk: IndexedChunk; score: number }[] {
    const candidateLimit = Math.max(20, limit * 4);
    const semantic = similarities
      .map((score, index) => ({ score, index }))
      .filter((item): item is { score: number; index: number } =>
        item.score !== null && Number.isFinite(item.score))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, candidateLimit);

    const documents = chunks.map((chunk) =>
      this.tokenize([chunk.filePath, chunk.symbolName, chunk.className, chunk.content]
        .filter(Boolean).join(' ')),
    );
    const terms = [...new Set(this.tokenize(query))];
    const averageLength = documents.reduce((sum, doc) => sum + doc.length, 0) /
      Math.max(documents.length, 1);
    const frequencies = documents.map((doc) => {
      const counts = new Map<string, number>();
      for (const term of doc) counts.set(term, (counts.get(term) ?? 0) + 1);
      return counts;
    });
    const idf = new Map(terms.map((term) => {
      const matching = frequencies.filter((counts) => counts.has(term)).length;
      return [term, Math.log(1 + (chunks.length - matching + 0.5) / (matching + 0.5))];
    }));
    const lexical = frequencies.map((counts, index) => {
      let score = 0;
      for (const term of terms) {
        const frequency = counts.get(term) ?? 0;
        if (!frequency) continue;
        const lengthFactor = 1 - BM25_B +
          BM25_B * documents[index].length / Math.max(averageLength, 1);
        score += (idf.get(term) ?? 0) *
          frequency * (BM25_K1 + 1) / (frequency + BM25_K1 * lengthFactor);
      }
      return { index, score };
    }).filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, candidateLimit);

    // Fuse ranks because cosine and BM25 scores have different scales.
    const fused = new Map<number, number>();
    for (const ranking of [semantic, lexical]) {
      ranking.forEach(({ index }, position) => {
        fused.set(index, (fused.get(index) ?? 0) + 1 / (RRF_K + position + 1));
      });
    }
    return [...fused.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, limit)
      .map(([index, score]) => ({ chunk: chunks[index], score }));
  }

  private tokenize(text: string): string[] {
    const words = text.match(/[A-Za-z_$][A-Za-z0-9_$]*|\d+/g) ?? [];
    return words.flatMap((word) => {
      const parts = word.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
        .split(/[\s_$]+/).filter(Boolean).map((part) => part.toLowerCase());
      const whole = word.toLowerCase();
      return [...new Set([whole, ...parts])];
    });
  }
}
