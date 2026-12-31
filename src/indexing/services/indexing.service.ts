import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Types } from 'mongoose';
import { CodebaseService } from '../../codebase/services/codebase.service.js';
import { ProjectRevisionStatus } from '../../codebase/entities/projectRevision.entity.js';
import { StorageService } from '../../codebase/services/storage.service.js';
import { IndexingStatus } from '../entities/indexingRun.entity.js';
import { IndexedChunkRepository } from '../repositories/indexed-chunk.repository.js';
import { IndexingRunRepository } from '../repositories/indexing.repository.js';
import { EmbeddingService } from './embedding.service.js';
import { CodeChunkerService, type CodeChunk } from './code-chunker.service.js';
import {
  INDEXING_QUEUE,
  INDEX_REVISION_JOB,
  type IndexRevisionJob,
} from '../indexing-queue.constants.js';

const SUPPORTED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.html',
  '.css',
  '.scss',
  '.py',
  '.java',
  '.go',
  '.rs',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.php',
  '.rb',
  '.sh',
  '.yaml',
  '.yml',
  '.toml',
  '.sql',
]);

const MAX_FILE_SIZE_BYTES = 1024 * 1024;

@Injectable()
export class IndexingService {
  private readonly logger = new Logger(IndexingService.name);

  constructor(
    private readonly indexingRunRepository: IndexingRunRepository,
    private readonly indexedChunkRepository: IndexedChunkRepository,
    private readonly codebaseService: CodebaseService,
    private readonly storageService: StorageService,
    private readonly embeddingService: EmbeddingService,
    private readonly codeChunker: CodeChunkerService,
    @InjectQueue(INDEXING_QUEUE)
    private readonly indexingQueue: Queue<IndexRevisionJob>,
  ) {}

  async createIndexingRun(
    userId: Types.ObjectId,
    projectId: Types.ObjectId,
    revisionId: Types.ObjectId,
  ) {
    const revision = await this.codebaseService.findRevision(
      projectId,
      revisionId,
      userId,
    );

    // The current upload pipeline marks extracted revisions as UPLOADED and
    // does not transition them to READY. Accept both states until that
    // separate revision lifecycle is implemented.
    if (
      revision.status !== ProjectRevisionStatus.READY &&
      revision.status !== ProjectRevisionStatus.UPLOADED
    ) {
      throw new ConflictException('Cannot index a revision that is not ready.');
    }

    const activeRun = await this.indexingRunRepository.findOne({
      revisionId,
      status: { $in: [IndexingStatus.QUEUED, IndexingStatus.RUNNING] },
    });

    if (activeRun) {
      throw new ConflictException('This revision is already being indexed.');
    }

    if (!revision.sourceStoragePrefix) {
      throw new ConflictException('This revision has no extracted source files.');
    }

    const run = await this.indexingRunRepository.create({
      revisionId,
      status: IndexingStatus.QUEUED,
    }).catch((error: unknown) => {
      // The unique partial index also covers concurrent requests.
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        throw new ConflictException('This revision is already being indexed.');
      }
      throw error;
    });

    try {
      await this.indexingQueue.add(INDEX_REVISION_JOB, {
        runId: run._id.toString(),
        projectId: projectId.toString(),
        revisionId: revisionId.toString(),
        sourceStoragePrefix: revision.sourceStoragePrefix,
      }, { jobId: run._id.toString() });
    } catch (error: unknown) {
      await this.indexingRunRepository.findOneAndUpdate(
        { _id: run._id, status: IndexingStatus.QUEUED },
        { $set: {
          status: IndexingStatus.FAILED,
          completedAt: new Date(),
          errorMessage: 'Could not enqueue indexing job.',
        } },
      );
      this.logger.error('Could not enqueue indexing job: ' + this.errorMessage(error));
      throw new ServiceUnavailableException('Could not enqueue indexing job.');
    }

    return run;
  }

  async processIndexingRun(
    runId: Types.ObjectId,
    projectId: Types.ObjectId,
    revisionId: Types.ObjectId,
    sourceStoragePrefix: string,
    finalAttempt: boolean,
  ): Promise<void> {
    let filesTotal = 0;
    let filesProcessed = 0;
    let filesFailed = 0;
    let chunksCreated = 0;

    try {
      // A stalled or retried job may already be marked RUNNING.
      const claimedRun = await this.indexingRunRepository.findOneAndUpdate(
        { _id: runId, status: { $in: [IndexingStatus.QUEUED, IndexingStatus.RUNNING] } },
        {
          $set: {
            status: IndexingStatus.RUNNING,
            startedAt: new Date(),
            filesTotal: 0,
            filesProcessed: 0,
            filesFailed: 0,
            chunksCreated: 0,
            errorMessage: undefined,
          },
        },
      );

      if (!claimedRun) return;

      // Start clean so a re-index replaces the previous revision index.
      await this.indexedChunkRepository.deleteMany({ revisionId });

      const files = await this.codebaseService.findIndexableRevisionFiles(
        revisionId,
      );
      filesTotal = files.length;

      for (const file of files) {
        const extension = file.extension?.toLowerCase() ?? '';

        // Unsupported formats are skipped and counted as examined files.
        if (!SUPPORTED_EXTENSIONS.has(extension)) {
          filesProcessed++;
          continue;
        }

        if (file.sizeBytes > MAX_FILE_SIZE_BYTES) {
          filesFailed++;
          continue;
        }

        let chunksSavedForFile = 0;

        try {
          const storageKey = `${sourceStoragePrefix}/${file.path}`;
          const buffer = await this.storageService.readBuffer(storageKey);
          const content = buffer.toString('utf8');

          // Avoid trying to embed binary or blank content.
          if (content.includes('\0') || content.trim().length === 0) {
            filesProcessed++;
            continue;
          }

          const chunks = await this.codeChunker.limitTokens(
            this.codeChunker.chunk(content, file.path),
            (chunk) => this.embeddingService.countTokens(this.embeddingText(file.path, chunk)),
          );

          for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
            const chunk = chunks[chunkIndex];
            const embedding = await this.embeddingService.embed(
              this.embeddingText(file.path, chunk),
            );

            await this.indexedChunkRepository.create({
              projectId,
              revisionId,
              indexingRunId: runId,
              filePath: file.path,
              chunkIndex,
              ...chunk,
              embedding,
            });

            chunksSavedForFile++;
            chunksCreated++;
          }

          filesProcessed++;
        } catch (error: unknown) {
          // Do not leave half of a file in the index if one of its chunks fails.
          await this.indexedChunkRepository.deleteMany({
            revisionId,
            indexingRunId: runId,
            filePath: file.path,
          });
          chunksCreated -= chunksSavedForFile;
          filesFailed++;
          this.logger.warn(
            `Could not index ${file.path}: ${this.errorMessage(error)}`,
          );
          throw error;
        }
      }

      if (filesFailed > 0 && filesFailed === filesTotal) {
        throw new Error('Every indexable file failed to index.');
      }

      // Save aggregate counts once at the end, as requested. During the job,
      // the run remains RUNNING and its counters remain at their initial values.
      await this.indexingRunRepository.findOneAndUpdate(
        { _id: runId },
        {
          $set: {
            status: IndexingStatus.COMPLETED,
            filesTotal,
            filesProcessed,
            filesFailed,
            chunksCreated,
            completedAt: new Date(),
          },
        },
      );
    } catch (error: unknown) {
      const message = this.errorMessage(error);
      this.logger.error(`Indexing run ${runId} failed: ${message}`);

      // Remove any partial results left by a failed run.
      await this.indexedChunkRepository
        .deleteMany({ indexingRunId: runId })
        .catch((cleanupError: unknown) => {
          this.logger.error(
            `Could not clean chunks for run ${runId}: ${this.errorMessage(cleanupError)}`,
          );
        });

      await this.indexingRunRepository.findOneAndUpdate(
        { _id: runId },
        {
          $set: {
            status: finalAttempt ? IndexingStatus.FAILED : IndexingStatus.QUEUED,
            filesTotal,
            filesProcessed,
            filesFailed,
            chunksCreated: 0,
            completedAt: finalAttempt ? new Date() : undefined,
            errorMessage: message.slice(0, 1000),
          },
        },
      );
      throw error;
    }
  }

  async findIndexingRuns(
    userId: Types.ObjectId,
    projectId: Types.ObjectId,
    revisionId: Types.ObjectId,
  ) {
    await this.codebaseService.findRevision(projectId, revisionId, userId);

    return this.indexingRunRepository.find(
      { revisionId },
      { sort: { createdAt: -1 } },
    );
  }

  async findIndexingRun(
    userId: Types.ObjectId,
    projectId: Types.ObjectId,
    revisionId: Types.ObjectId,
    runId: Types.ObjectId,
  ) {
    await this.codebaseService.findRevision(projectId, revisionId, userId);

    const indexingRun = await this.indexingRunRepository.findOne({
      _id: runId,
      revisionId,
    });

    if (!indexingRun) {
      throw new NotFoundException('Indexing run not found.');
    }

    return indexingRun;
  }

  async markUnfinishedRunFailed(runId: Types.ObjectId, message: string): Promise<void> {
    const run = await this.indexingRunRepository.findOneAndUpdate(
      { _id: runId, status: { $in: [IndexingStatus.QUEUED, IndexingStatus.RUNNING] } },
      { $set: {
        status: IndexingStatus.FAILED,
        completedAt: new Date(),
        chunksCreated: 0,
        errorMessage: message.slice(0, 1000),
      } },
    );
    if (run) await this.indexedChunkRepository.deleteMany({ indexingRunId: runId });
  }

  private embeddingText(filePath: string, chunk: CodeChunk): string {
    return chunk.strategy === 'ast'
      ? [
          'File: ' + filePath,
          chunk.className ? 'Class: ' + chunk.className : '',
          chunk.symbolName ? 'Symbol: ' + chunk.symbolName : '',
          chunk.content,
        ].filter(Boolean).join('\n')
      : chunk.content;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
