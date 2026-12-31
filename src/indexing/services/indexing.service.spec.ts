import { jest } from '@jest/globals';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ProjectRevisionStatus } from '../../codebase/entities/projectRevision.entity.js';
import { INDEX_REVISION_JOB } from '../indexing-queue.constants.js';
import { IndexingStatus } from '../entities/indexingRun.entity.js';
import { IndexingService } from './indexing.service.js';

describe('IndexingService queue integration', () => {
  const userId = new Types.ObjectId();
  const projectId = new Types.ObjectId();
  const revisionId = new Types.ObjectId();
  const runId = new Types.ObjectId();
  const run = { _id: runId, status: IndexingStatus.QUEUED };

  function setup() {
    const runs = {
      findOne: jest.fn<() => Promise<unknown>>().mockResolvedValue(null),
      create: jest.fn<() => Promise<unknown>>().mockResolvedValue(run),
      findOneAndUpdate: jest.fn<() => Promise<unknown>>().mockResolvedValue(run),
    };
    const chunks = {
      deleteMany: jest.fn<() => Promise<unknown>>().mockResolvedValue({}),
    };
    const codebase = {
      findRevision: jest.fn<() => Promise<unknown>>().mockResolvedValue({
        status: ProjectRevisionStatus.READY,
        sourceStoragePrefix: 'sources/revision',
      }),
      findIndexableRevisionFiles: jest.fn<() => Promise<unknown>>().mockResolvedValue([]),
    };
    const queue = {
      add: jest.fn<() => Promise<unknown>>().mockResolvedValue({}),
    };
    const service = new IndexingService(
      runs as never, chunks as never, codebase as never,
      {} as never, {} as never, {} as never, queue as never,
    );
    return { service, runs, chunks, codebase, queue };
  }

  it('publishes a queued run with a stable job ID', async () => {
    const { service, runs, queue } = setup();
    await expect(service.createIndexingRun(userId, projectId, revisionId)).resolves.toBe(run);
    expect(runs.create).toHaveBeenCalledWith({ revisionId, status: IndexingStatus.QUEUED });
    expect(queue.add).toHaveBeenCalledWith(INDEX_REVISION_JOB, {
      runId: runId.toString(),
      projectId: projectId.toString(),
      revisionId: revisionId.toString(),
      sourceStoragePrefix: 'sources/revision',
    }, { jobId: runId.toString() });
  });

  it('marks the run failed when publishing fails', async () => {
    const { service, runs, queue } = setup();
    queue.add.mockRejectedValue(new Error('Redis unavailable'));
    await expect(service.createIndexingRun(userId, projectId, revisionId))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(runs.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: runId, status: IndexingStatus.QUEUED },
      { $set: expect.objectContaining({ status: IndexingStatus.FAILED }) },
    );
  });

  it('rejects a concurrent run detected by the unique index', async () => {
    const { service, runs, queue } = setup();
    runs.create.mockRejectedValue({ code: 11000 });
    await expect(service.createIndexingRun(userId, projectId, revisionId))
      .rejects.toBeInstanceOf(ConflictException);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('completes a run and replaces previous chunks', async () => {
    const { service, runs, chunks } = setup();
    await service.processIndexingRun(runId, projectId, revisionId, 'sources/revision', false);
    expect(chunks.deleteMany).toHaveBeenCalledWith({ revisionId });
    expect(runs.findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: runId },
      { $set: expect.objectContaining({ status: IndexingStatus.COMPLETED, chunksCreated: 0 }) },
    );
  });

  it.each([false, true])('updates status after a processing error, final attempt %s', async (final) => {
    const { service, runs, chunks, codebase } = setup();
    codebase.findIndexableRevisionFiles.mockRejectedValue(new Error('Read failed'));
    await expect(service.processIndexingRun(runId, projectId, revisionId, 'sources/revision', final))
      .rejects.toThrow('Read failed');
    expect(chunks.deleteMany).toHaveBeenCalledWith({ indexingRunId: runId });
    expect(runs.findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: runId },
      { $set: expect.objectContaining({
        status: final ? IndexingStatus.FAILED : IndexingStatus.QUEUED,
        chunksCreated: 0,
      }) },
    );
  });
});
