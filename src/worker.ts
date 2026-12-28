import { NestFactory } from '@nestjs/core';
import { IndexingWorkerModule } from './indexing/indexing-worker.module.js';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(IndexingWorkerModule);
  app.enableShutdownHooks();
}

void bootstrap();
