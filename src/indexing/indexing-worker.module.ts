import { Module } from '@nestjs/common';
import { AppModule } from '../app.module.js';
import { IndexingModule } from './indexing.module.js';
import { IndexingProcessor } from './indexing.processor.js';

@Module({
  imports: [AppModule, IndexingModule],
  providers: [IndexingProcessor],
})
export class IndexingWorkerModule {}
