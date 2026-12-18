import {
  Body,
  ConsoleLogger,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
} from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  asPlainObject,
  findUnknownFields,
  PaginationQuery,
  parsePaginationQuery,
  readInt,
  readString,
  ValidationResult,
} from '../src/common/http/input-validation';
import { InputValidationPipe } from '../src/common/http/input-validation.pipe';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type DraftInput = {
  body: string;
  baseVersion: number;
};

function parseDraftInput(input: unknown): ValidationResult<DraftInput> {
  const record = asPlainObject(input);
  if (!record) {
    return {
      ok: false,
      fieldErrors: [
        { field: '$root', code: 'INVALID_TYPE', message: 'Expected an object' },
      ],
    };
  }

  const errors = findUnknownFields(record, ['body', 'baseVersion']);
  const body = readString(
    record,
    'body',
    { minLength: 1, maxLength: 120 },
    errors,
  );
  const baseVersion = readInt(
    record,
    'baseVersion',
    { min: 0, max: 100000 },
    errors,
  );

  if (errors.length > 0 || body === undefined || baseVersion === undefined) {
    return { ok: false, fieldErrors: errors };
  }

  return { ok: true, value: { body, baseVersion } };
}

const handled = vi.fn();

@Controller('__test')
class ValidationProbeController {
  @Get('items')
  listItems(
    @Query(new InputValidationPipe(parsePaginationQuery))
    query: PaginationQuery,
  ): PaginationQuery {
    handled('items', query);
    return query;
  }

  @Post('drafts')
  @HttpCode(200)
  saveDraft(
    @Body(new InputValidationPipe(parseDraftInput)) payload: DraftInput,
  ): DraftInput {
    handled('drafts', payload);
    return payload;
  }
}

describe('Input validation contract (e2e)', () => {
  let app: INestApplication<App>;
  const messages: unknown[] = [];

  function logsFor(requestId: string): Record<string, unknown>[] {
    return messages.filter((entry): entry is Record<string, unknown> => {
      if (typeof entry !== 'object' || entry === null) {
        return false;
      }
      const row = entry as Record<string, unknown>;
      return (
        row.event === 'http.request.completed' && row.requestId === requestId
      );
    });
  }

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [ValidationProbeController],
    })
      .overrideProvider(PrismaService)
      .useValue({ user: { findFirst: vi.fn().mockResolvedValue(null) } })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    handled.mockReset();
    messages.length = 0;
    vi.spyOn(ConsoleLogger.prototype, 'log').mockImplementation(
      (message: unknown, ...rest: unknown[]) => {
        messages.push(message, ...rest);
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('applies pagination defaults and accepts valid query parameters', async () => {
    await request(app.getHttpServer())
      .get('/__test/items')
      .expect('X-Request-Id', uuidV4)
      .expect(200)
      .expect({ page: 1, limit: 20 });

    await request(app.getHttpServer())
      .get('/__test/items?page=2&limit=50')
      .expect('X-Request-Id', uuidV4)
      .expect(200)
      .expect({ page: 2, limit: 50 });

    expect(handled).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid and unknown query params without leaking private values', async () => {
    const response = await request(app.getHttpServer())
      .get('/__test/items?page=0&limit=10px&extra=03C_PRIVATE_QUERY')
      .expect('X-Request-Id', uuidV4)
      .expect('Cache-Control', 'no-store')
      .expect(400);

    const id = response.headers['x-request-id'] as string;
    expect(response.body).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request input',
      requestId: id,
      fieldErrors: [
        {
          field: 'extra',
          code: 'UNKNOWN_FIELD',
          message: 'Field is not allowed',
        },
        {
          field: 'page',
          code: 'OUT_OF_RANGE',
          message: 'Must be between 1 and 1000',
        },
        {
          field: 'limit',
          code: 'INVALID_TYPE',
          message: 'Must be an integer',
        },
      ],
    });
    expect(handled).not.toHaveBeenCalled();
    expect(logsFor(id)).toHaveLength(1);
    expect(logsFor(id)[0]).toMatchObject({
      route: '/__test/items',
      statusCode: 400,
      errorCode: 'VALIDATION_ERROR',
    });
    expect(JSON.stringify(response.body)).not.toContain('03C_PRIVATE_');
    expect(JSON.stringify(messages)).not.toContain('03C_PRIVATE_');
  });

  it('rejects repeated query parameters that Express parse as arrays', async () => {
    const response = await request(app.getHttpServer())
      .get('/__test/items?limit=10&limit=20')
      .expect('X-Request-Id', uuidV4)
      .expect(400);

    expect(response.body).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request input',
      requestId: response.headers['x-request-id'],
      fieldErrors: [
        {
          field: 'limit',
          code: 'INVALID_TYPE',
          message: 'Must be an integer',
        },
      ],
    });
    expect(handled).not.toHaveBeenCalled();
  });

  it('trims valid body strings before passing payload to controller', async () => {
    await request(app.getHttpServer())
      .post('/__test/drafts')
      .send({ body: '  closure answer  ', baseVersion: 1 })
      .expect('X-Request-Id', uuidV4)
      .expect(200)
      .expect({ body: 'closure answer', baseVersion: 1 });

    expect(handled).toHaveBeenCalledWith('drafts', {
      body: 'closure answer',
      baseVersion: 1,
    });
  });

  it('rejects unknown privileged fields and __proto__ keys', async () => {
    const response = await request(app.getHttpServer())
      .post('/__test/drafts')
      .type('json')
      .send(
        '{"body":"ok","baseVersion":1,"ownerUserId":"03C_PRIVATE_USER","__proto__":{"role":"admin"}}',
      )
      .expect('X-Request-Id', uuidV4)
      .expect('Cache-Control', 'no-store')
      .expect(400);

    const id = response.headers['x-request-id'] as string;
    expect(response.body).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request input',
      requestId: id,
      fieldErrors: [
        {
          field: 'ownerUserId',
          code: 'UNKNOWN_FIELD',
          message: 'Field is not allowed',
        },
        {
          field: '__proto__',
          code: 'UNKNOWN_FIELD',
          message: 'Field is not allowed',
        },
      ],
    });
    expect(handled).not.toHaveBeenCalled();
    expect(JSON.stringify(response.body)).not.toContain('03C_PRIVATE_');
    expect(JSON.stringify(messages)).not.toContain('03C_PRIVATE_');
  });

  it('rejects non-object JSON payloads cleanly', async () => {
    const response = await request(app.getHttpServer())
      .post('/__test/drafts')
      .type('json')
      .send('["03C_PRIVATE_ARRAY_ITEM"]')
      .expect('X-Request-Id', uuidV4)
      .expect(400);

    expect(response.body).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request input',
      requestId: response.headers['x-request-id'],
      fieldErrors: [
        {
          field: '$root',
          code: 'INVALID_TYPE',
          message: 'Expected an object',
        },
      ],
    });
    expect(handled).not.toHaveBeenCalled();
    expect(JSON.stringify(response.body)).not.toContain('03C_PRIVATE_');
    expect(JSON.stringify(messages)).not.toContain('03C_PRIVATE_');
  });

  it('reports field length and range errors without echoing private body values', async () => {
    const response = await request(app.getHttpServer())
      .post('/__test/drafts')
      .send({
        body: `03C_PRIVATE_BODY_${'a'.repeat(120)}`,
        baseVersion: -1,
      })
      .expect('X-Request-Id', uuidV4)
      .expect('Cache-Control', 'no-store')
      .expect(400);

    const id = response.headers['x-request-id'] as string;
    expect(response.body).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request input',
      requestId: id,
      fieldErrors: [
        {
          field: 'body',
          code: 'TOO_LONG',
          message: 'Must be at most 120 characters',
        },
        {
          field: 'baseVersion',
          code: 'OUT_OF_RANGE',
          message: 'Must be between 0 and 100000',
        },
      ],
    });
    expect(handled).not.toHaveBeenCalled();
    expect(logsFor(id)).toHaveLength(1);
    expect(logsFor(id)[0]).toMatchObject({
      route: '/__test/drafts',
      statusCode: 400,
      errorCode: 'VALIDATION_ERROR',
    });
    expect(JSON.stringify(response.body)).not.toContain('03C_PRIVATE');
    expect(JSON.stringify(messages)).not.toContain('03C_PRIVATE');
  });
});
