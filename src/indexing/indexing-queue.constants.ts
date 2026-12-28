export const INDEXING_QUEUE = 'codebase-indexing';
export const INDEX_REVISION_JOB = 'index-revision';

export interface IndexRevisionJob {
  runId: string;
  projectId: string;
  revisionId: string;
  sourceStoragePrefix: string;
}
