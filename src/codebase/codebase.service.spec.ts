import { Test, TestingModule } from '@nestjs/testing';
import { CodebaseService } from './services/codebase.service.js';

describe('CodebaseService', () => {
  let service: CodebaseService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [CodebaseService],
    }).useMocker(() => ({})).compile();

    service = module.get<CodebaseService>(CodebaseService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
