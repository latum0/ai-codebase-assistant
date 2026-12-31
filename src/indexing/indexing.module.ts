import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { CodebaseModule } from '../codebase/codebase.module.js';
import { IndexingController } from './controllers/indexing.controller.js';
import {
  IndexedChunk,
  IndexedChunkSchema,
} from './entities/indexed-chunk.entity.js';
import { IndexedChunkRepository } from './repositories/indexed-chunk.repository.js';
import { IndexingRunRepository } from './repositories/indexing.repository.js';
import { EmbeddingService } from './services/embedding.service.js';
import { CodeChunkerService } from './services/code-chunker.service.js';
import { IndexingService } from './services/indexing.service.js';
import { INDEXING_QUEUE } from './indexing-queue.constants.js';
import {
  IndexingRun,
  IndexingRunSchema,
} from './entities/indexingRun.entity.js';

@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get<string>('REDIS_HOST', 'localhost'),
          port: config.get<number>('REDIS_PORT', 6379),
        },
      }),
    }),
    BullModule.registerQueueAsync({
      name: INDEXING_QUEUE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        // HTTP producers fail promptly while workers retain their reconnecting connection.
        connection: {
          host: config.get<string>('REDIS_HOST', 'localhost'),
          port: config.get<number>('REDIS_PORT', 6379),
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 5000,
        },
        skipWaitingForReady: true,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: { age: 86400, count: 1000 },
          removeOnFail: { age: 604800, count: 1000 },
        },
      }),
    }),
    CodebaseModule,
    MongooseModule.forFeature([
      { name: IndexingRun.name, schema: IndexingRunSchema },
      { name: IndexedChunk.name, schema: IndexedChunkSchema },
    ]),
  ],
  controllers: [IndexingController],
  providers: [
    IndexingService,
    IndexingRunRepository,
    IndexedChunkRepository,
    EmbeddingService,
    CodeChunkerService,
  ],
  exports: [IndexedChunkRepository, EmbeddingService, IndexingService],
})
export class IndexingModule {}
