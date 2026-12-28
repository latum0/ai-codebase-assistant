import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Types } from 'mongoose';
import {
  INDEXING_QUEUE,
  INDEX_REVISION_JOB,
  type IndexRevisionJob,
} from './indexing-queue.constants.js';
import { IndexingService } from './services/indexing.service.js';

@Processor(INDEXING_QUEUE, { concurrency: 1 })
export class IndexingProcessor extends WorkerHost {
  private readonly logger = new Logger(IndexingProcessor.name);

  constructor(private readonly indexingService: IndexingService) {
    super();
  }

  async process(job: Job<IndexRevisionJob>): Promise<void> {
    if (job.name !== INDEX_REVISION_JOB) throw new Error('Unknown indexing job.');
    const { runId, projectId, revisionId, sourceStoragePrefix } = job.data;
    const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    await this.indexingService.processIndexingRun(
      new Types.ObjectId(runId),
      new Types.ObjectId(projectId),
      new Types.ObjectId(revisionId),
      sourceStoragePrefix,
      finalAttempt,
    );
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<IndexRevisionJob> | undefined, error: Error): Promise<void> {
    if (!job) return;
    try {
      // BullMQ can also fail a job after repeated worker stalls.
      if (await job.getState() === 'failed') {
        await this.indexingService.markUnfinishedRunFailed(
          new Types.ObjectId(job.data.runId),
          error.message,
        );
      }
    } catch (cleanupError: unknown) {
      this.logger.error('Could not update failed indexing run', cleanupError);
    }
  }
}
