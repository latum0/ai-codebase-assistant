# Code chunking

Indexing uses the TypeScript compiler parser for .ts, .tsx, .js, .jsx,
.mjs and .cjs files. Other supported file types use character chunking.
Classes are split into declaration and member chunks, top-level declarations
are kept together where possible, and adjacent imports are grouped.

Chunks are capped at 1,200 JavaScript string units. Larger declarations are
split near whitespace with up to 150 units of overlap.

Before embedding, Gemini counts the tokens in each chunk. Chunks over
512 tokens are split and counted again. Counting adds an API request per
candidate chunk and can fail indexing for a file if the provider is unavailable.

Start a new indexing run for a revision to use the updated chunking.
The current indexing workflow removes previous chunks when reindexing.
