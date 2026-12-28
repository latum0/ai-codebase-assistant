import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import Joi from 'joi';
import { AuthModule } from './auth/auth.module.js';
import { HealthModule } from './health/health.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { UsersModule } from './users/users.module.js';
import { CodebaseModule } from './codebase/codebase.module.js';
import { IndexingModule } from './indexing/indexing.module.js';
import { RetrievalModule } from './retrieval/retrieval.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        NODE_ENV: Joi.string()
          .valid('development', 'test', 'production')
          .default('development'),
        PORT: Joi.number().port().default(3000),
        API_PREFIX: Joi.string().default('api'),
        MONGODB_URI: Joi.string().required(),
        REDIS_HOST: Joi.string().default('localhost'),
        REDIS_PORT: Joi.number().port().default(6379),
        CORS_ORIGIN: Joi.string().default('http://localhost:5173'),
        // Optional at startup so the API can run before Gemini is configured.
        // Indexing will report a clear error until a key is supplied.
        GEMINI_API_KEY: Joi.string().allow('').default(''),
        GEMINI_EMBEDDING_MODEL: Joi.string().default('gemini-embedding-001'),
        GROQ_API_KEY: Joi.string().allow('').default(''),
        GROQ_GENERATION_MODEL: Joi.string().default('openai/gpt-oss-20b'),
      }),
    }),

    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        uri: configService.getOrThrow<string>('MONGODB_URI'),
      }),
    }),

    UsersModule,
    HealthModule,
    AuthModule,
    ProjectsModule,
    CodebaseModule,
    IndexingModule,
    RetrievalModule,
  ],
})
export class AppModule {}
