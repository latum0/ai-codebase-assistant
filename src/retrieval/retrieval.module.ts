import { Module } from '@nestjs/common';
import { CodebaseModule } from '../codebase/codebase.module.js';
import { IndexingModule } from '../indexing/indexing.module.js';
import { RetrievalController } from './controllers/retrieval.controller.js';
import { OpenModelAnswerService } from './services/open-model-answer.service.js';
import { RetrievalService } from './services/retrieval.service.js';
import { HybridSearchService } from './services/hybrid-search.service.js';

@Module({
  imports: [CodebaseModule, IndexingModule],
  controllers: [RetrievalController],
  providers: [RetrievalService, OpenModelAnswerService, HybridSearchService],
})
export class RetrievalModule {}
