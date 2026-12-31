import { jest } from '@jest/globals';
import { Types } from 'mongoose';
import type { Job } from 'bullmq';
import { IndexingProcessor } from './indexing.processor.js';
import { INDEX_REVISION_JOB, type IndexRevisionJob } from './indexing-queue.constants.js';

describe('IndexingProcessor', () => {
  const data = {
    runId: new Types.ObjectId().toString(),
    projectId: new Types.ObjectId().toString(),
    revisionId: new Types.ObjectId().toString(),
    sourceStoragePrefix: 'sources/revision',
  };

  function setup() {
    const service = {
      processIndexingRun: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      markUnfinishedRunFailed: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    return { service, processor: new IndexingProcessor(service as never) };
  }

  it.each([
    [0, false],
    [2, true],
  ])('passes the final-attempt flag for attempt %i', async (attemptsMade, final) => {
    const { service, processor } = setup();
    const job = {
      name: INDEX_REVISION_JOB, data, attemptsMade, opts: { attempts: 3 },
    } as unknown as Job<IndexRevisionJob>;
    await processor.process(job);
    expect(service.processIndexingRun).toHaveBeenCalledWith(
      new Types.ObjectId(data.runId), new Types.ObjectId(data.projectId),
      new Types.ObjectId(data.revisionId), data.sourceStoragePrefix, final,
    );
  });

  it('marks a stalled job failed only after BullMQ reports a terminal failure', async () => {
    const { service, processor } = setup();
    const getState = jest.fn<() => Promise<string>>().mockResolvedValue('delayed');
    const job = { data, getState } as unknown as Job<IndexRevisionJob>;
    await processor.onFailed(job, new Error('stalled'));
    expect(service.markUnfinishedRunFailed).not.toHaveBeenCalled();
    getState.mockResolvedValue('failed');
    await processor.onFailed(job, new Error('stalled'));
    expect(service.markUnfinishedRunFailed)
      .toHaveBeenCalledWith(new Types.ObjectId(data.runId), 'stalled');
  });
});
