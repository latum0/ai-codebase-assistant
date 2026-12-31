import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { login } from './login.js';
import cookieParser from 'cookie-parser';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { INDEXING_QUEUE } from '../../src/indexing/indexing-queue.constants.js';

export const appInit = async (indexingQueue?: Pick<Queue, 'add'>): Promise<{
  app: INestApplication;
  accessToken: string;
  refreshCookie: string;
}> => {
  const builder = Test.createTestingModule({
    imports: [AppModule],
  });
  if (indexingQueue) {
    builder.overrideProvider(getQueueToken(INDEXING_QUEUE)).useValue(indexingQueue);
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication();

  app.use(cookieParser());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  await app.init();

  const { accessToken, refreshCookie } = await login(app);

  return { app, accessToken, refreshCookie };
};
