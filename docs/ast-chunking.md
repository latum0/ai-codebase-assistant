# Code chunking

Indexing uses the TypeScript compiler parser for .ts, .tsx, .js, .jsx,
.mjs and .cjs files. Other supported file types use character chunking.
The parser splits classes into a declaration chunk and member chunks, keeps
top-level functions and declarations together, and groups adjacent imports.

Each chunk records its strategy and one-based source line range. When available,
it also records the class name, symbol name and symbol type. For AST chunks,
the file path and available names are included in the embedding input. The
stored content remains the original source text.

Chunks are capped at 1,200 JavaScript string units. Larger declarations are split
near whitespace with up to 150 units of overlap. This is a character limit,
not a model token count. Gemini also counts the complete embedding input,
including file and symbol labels. Inputs over 512 tokens are split and counted
again. Counting adds API requests and may fail if the provider is unavailable.

Existing indexed chunks remain readable without the new optional metadata.
Start a new indexing run for a revision to populate it. The current indexing
workflow removes that revision's previous chunks when reindexing, so search can
be incomplete until the run finishes.
