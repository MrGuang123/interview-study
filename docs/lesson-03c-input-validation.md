# 手写学习 03C：运行时输入校验与字段错误

日期：2026-12-17。状态：**教学步骤已提供，等待用户手写和执行**。03B 已按用户反馈与本机检查完成；本轮只维护文档，并在临时副本验证教程，不代写练习源码或新增依赖。

本课完成 [阶段 2 清单](stage-2-first-slice.md) 2.7 的最后一步：在请求进入 Controller 处理之前校验 Query 与 Body，拒绝未知字段和非法格式，并返回结构化、脱敏的 `VALIDATION_ERROR` 与 `fieldErrors`，同时继续关联 `X-Request-Id` 与 JSON 完成日志。后续即将进入 **2.8 身份与独立设备会话**。

沿用你当前的 CommonJS 输出、无扩展名相对导入和现有依赖。本课不要求修改 `package.json`、`tsconfig.json`、Prisma 或环境文件，也不提前在生产路由添加测试接口。终端命令从仓库根执行：

```sh
cd /Users/ytg/Documents/study/interview-study
```

教程预核验：2026-12-17，将下文 5 段 TypeScript 原样提取到当前应用的独立临时副本，使用 Node `24.19.0`、pnpm `11.22.0` 及现有依赖，通过 `oxlint --type-aware`（0 warnings / 0 errors）、`tsc --noEmit`、`nest build`、1 个默认单测和 19 个 HTTP E2E（允许本机监听，Prisma 为替身）；并验证 Node 可直接 `require` 编译后的 `AppModule`、`InputValidationPipe`、`input-validation` 与 `ValidationHttpException`。未修改仓库实际源码或连接真实数据库执行业务写入，不将临时副本通过记成用户已完成 03C。

## 1. 先明确本课行为与设计取舍

### HTTP 契约行为

| 场景 | HTTP 行为 |
| --- | --- |
| 合法 Query / Body | 正常进入 Controller，默认分页与首尾裁剪生效，返回原成功响应与 `X-Request-Id` |
| 字段校验失败 | `400` + `Cache-Control: no-store` + `X-Request-Id`；返回 `code: "VALIDATION_ERROR"`、`message: "Invalid request input"`、`requestId` 和 `fieldErrors` |
| `fieldErrors` 内容 | 仅含 `{ field, code, message }`，**绝不回显**客户端传入的非法原始值或私有正文 |
| 完成日志 | `statusCode: 400`、`errorCode: "VALIDATION_ERROR"`，同样不记录客户端输入内容 |
| 普通 `BadRequestException` | 仍走 03B 受控契约：`400` / `HTTP_400` / `"Bad Request"`，不透传 `exception.message` |
| 非法 JSON 语法 | 仍走 Express body parser + 03B 过滤器：`400` / `HTTP_400` / `"Bad Request"` |
| 03A 的 `GET /health/ready` 失败 | 仍为 `503` / `{"status":"not_ready"}`，保留运维契约 |

例如合法化失败时的 `400` 响应：

```json
{
  "code": "VALIDATION_ERROR",
  "message": "Invalid request input",
  "requestId": "本次请求的服务器 UUID",
  "fieldErrors": [
    { "field": "ownerUserId", "code": "UNKNOWN_FIELD", "message": "Field is not allowed" },
    { "field": "baseVersion", "code": "OUT_OF_RANGE", "message": "Must be between 0 and 100000" }
  ]
}
```

### 为什么本课先用 `InputParser<T>` + `PipeTransform`，而不急着装 `class-validator` 或 `zod`

- **`class-validator` + Nest 默认 `ValidationPipe` 依赖装饰器运行期反射元数据（`design:paramtypes`）**：Vitest 默认转译器不输出这种元数据（这正是 03A 要显式写 `@Inject(...)` 的原因），很容易出现“构建正常但单测/E2E 里 Pipe 拿不到类型或静默跳过校验”的隐蔽问题。
- **`InputValidationPipe<T>` 把 HTTP 边界与具体校验库解耦**：Controller 只依赖标准 `PipeTransform` 和一个 `InputParser<T>` 函数签名。本课先用纯 TypeScript 写透“原型检查、白名单拒绝、严格整数解析、数组参数防护、脱敏错误封套”五个核心原理；进入 **2.8 身份与会话** 时，如果你希望改用 `zod` 描述复杂 DTO，只需在 `InputParser<T>` 背后包一层 `zod` 适配器，HTTP 异常、日志和 `fieldErrors` 契约完全不用重写。

[Nest 校验指南](https://docs.nestjs.com/techniques/validation) / [Nest Pipes 说明](https://docs.nestjs.com/pipes)

## 2. 手写受控校验异常

新建 `apps/core-api/src/common/http/validation.exception.ts`，完整内容：

```ts
import { BadRequestException } from '@nestjs/common';

export type ValidationFieldError = {
  field: string;
  code: string;
  message: string;
};

export class ValidationHttpException extends BadRequestException {
  readonly errorCode = 'VALIDATION_ERROR' as const;
  readonly fieldErrors: readonly ValidationFieldError[];

  constructor(fieldErrors: readonly ValidationFieldError[]) {
    super('Invalid request input');
    this.fieldErrors =
      fieldErrors.length > 0
        ? fieldErrors.map((item) => ({
            field: item.field,
            code: item.code,
            message: item.message,
          }))
        : [
            {
              field: '$root',
              code: 'INVALID_INPUT',
              message: 'Invalid request input',
            },
          ];
  }
}
```

这里专门定义一个独立子类 `ValidationHttpException`，而不是在普通 `BadRequestException` 里塞自定义对象再让过滤器猜测怎么拆字段：

- 业务代码随意抛出的 `new BadRequestException('敏感内部信息')` 仍然会被 03B 的过滤器屏蔽成 `"Bad Request"`。
- 只有真正由输入校验管线抛出的 `ValidationHttpException`，才会向客户端公开白名单后的 `fieldErrors`。
- 构造器会浅拷贝错误条目，并在空数组兜底时给出 `$root` 错误，避免发出没有说明的空 `fieldErrors`。

## 3. 手写运行时输入解析器与基础校验器

新建 `apps/core-api/src/common/http/input-validation.ts`，完整内容：

```ts
import type { ValidationFieldError } from './validation.exception';

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; fieldErrors: ValidationFieldError[] };

export type InputParser<T> = (input: unknown) => ValidationResult<T>;

export type StringFieldOptions = {
  minLength: number;
  maxLength: number;
  trim?: boolean;
};

export type IntFieldOptions = {
  min: number;
  max: number;
  defaultValue?: number;
  coerceFromString?: boolean;
};

export type PaginationQuery = {
  page: number;
  limit: number;
};

const integerPattern = /^-?\d+$/;

export function asPlainObject(
  input: unknown,
): Record<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return null;
  }

  const prototype: unknown = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) {
    return null;
  }

  return input as Record<string, unknown>;
}

export function findUnknownFields(
  record: Record<string, unknown>,
  allowedFields: readonly string[],
): ValidationFieldError[] {
  const allowed = new Set(allowedFields);
  const errors: ValidationFieldError[] = [];

  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      errors.push({
        field: key,
        code: 'UNKNOWN_FIELD',
        message: 'Field is not allowed',
      });
    }
  }

  return errors;
}

export function readString(
  record: Record<string, unknown>,
  field: string,
  options: StringFieldOptions,
  errors: ValidationFieldError[],
): string | undefined {
  const raw = Object.hasOwn(record, field) ? record[field] : undefined;
  if (raw === undefined) {
    errors.push({ field, code: 'REQUIRED', message: 'Field is required' });
    return undefined;
  }

  if (typeof raw !== 'string') {
    errors.push({ field, code: 'INVALID_TYPE', message: 'Must be a string' });
    return undefined;
  }

  const value = options.trim === false ? raw : raw.trim();
  if (value.length < options.minLength) {
    errors.push({
      field,
      code: 'TOO_SHORT',
      message: `Must be at least ${options.minLength} characters`,
    });
    return undefined;
  }

  if (value.length > options.maxLength) {
    errors.push({
      field,
      code: 'TOO_LONG',
      message: `Must be at most ${options.maxLength} characters`,
    });
    return undefined;
  }

  return value;
}

export function readInt(
  record: Record<string, unknown>,
  field: string,
  options: IntFieldOptions,
  errors: ValidationFieldError[],
): number | undefined {
  const raw = Object.hasOwn(record, field) ? record[field] : undefined;
  if (raw === undefined) {
    if (options.defaultValue !== undefined) {
      return options.defaultValue;
    }
    errors.push({ field, code: 'REQUIRED', message: 'Field is required' });
    return undefined;
  }

  let parsed: number;
  if (typeof raw === 'number') {
    parsed = raw;
  } else if (
    options.coerceFromString === true &&
    typeof raw === 'string' &&
    integerPattern.test(raw)
  ) {
    parsed = Number(raw);
  } else {
    errors.push({
      field,
      code: 'INVALID_TYPE',
      message: 'Must be an integer',
    });
    return undefined;
  }

  if (!Number.isSafeInteger(parsed)) {
    errors.push({
      field,
      code: 'INVALID_TYPE',
      message: 'Must be an integer',
    });
    return undefined;
  }

  if (parsed < options.min || parsed > options.max) {
    errors.push({
      field,
      code: 'OUT_OF_RANGE',
      message: `Must be between ${options.min} and ${options.max}`,
    });
    return undefined;
  }

  return parsed;
}

export function parsePaginationQuery(
  input: unknown,
): ValidationResult<PaginationQuery> {
  const record = asPlainObject(input);
  if (!record) {
    return {
      ok: false,
      fieldErrors: [
        { field: '$root', code: 'INVALID_TYPE', message: 'Expected an object' },
      ],
    };
  }

  const errors = findUnknownFields(record, ['page', 'limit']);
  const page = readInt(
    record,
    'page',
    { min: 1, max: 1000, defaultValue: 1, coerceFromString: true },
    errors,
  );
  const limit = readInt(
    record,
    'limit',
    { min: 1, max: 50, defaultValue: 20, coerceFromString: true },
    errors,
  );

  if (errors.length > 0 || page === undefined || limit === undefined) {
    return { ok: false, fieldErrors: errors };
  }

  return { ok: true, value: { page, limit } };
}
```

重点理解这 5 个容易踩坑的边界设计：

1. **`asPlainObject` 允许 `Object.prototype` 和 `null` 原型**：Express 5 解析出来的 `req.query` 是 `Object.create(null)`（原型为 `null`），如果只认 `Object.prototype` 会把所有 Query 参数误判成非对象；同时它拒绝数组（如 JSON 顶层传 `[...]`）和内建类实例。
2. **`Object.hasOwn(record, field)` 防止原型属性干扰**：避免客户端虽然没传某字段，却读到 `toString`、`constructor` 等原型链上的属性；同时 `findUnknownFields` 配合 `Object.keys(record)` 可以捕获 JSON 文本里直接传的 `"__proto__"` 或越权字段 `"ownerUserId"`（拒绝 mass-assignment）。
3. **严格整数解析（`integerPattern` + `Number.isSafeInteger`）**：JavaScript 里 `Number('') === 0`、`parseInt('10px', 10) === 10`，都会偷偷放过脏数据；用 `/^-?\d+$/` + `Number.isSafeInteger` 才能拒绝 `"10px"`、`""`、`"1.5"`、`Infinity` 和超安全整数范围的数字。
4. **重复 Query 参数（HTTP Parameter Pollution）防护**：当客户端传 `?limit=10&limit=20` 时，Express 会把 `req.query.limit` 解析成数组 `['10', '20']`；`readInt` 只允许 `number` 或启用 `coerceFromString` 时的 `string`，因此数组会明确被拒绝成 `INVALID_TYPE`。
5. **`trim` 默认开启，同时保留 `trim: false`**：普通文本/回答做首尾去空格可避免空串绕过最小长度检查；但到 2.8 实现密码登录时，密码字段必须显式传 `trim: false`，不能擅自修改用户密码里的空格。

## 4. 手写 Nest Pipe 适配器

新建 `apps/core-api/src/common/http/input-validation.pipe.ts`，完整内容：

```ts
import type { PipeTransform } from '@nestjs/common';
import type { InputParser } from './input-validation';
import { ValidationHttpException } from './validation.exception';

export class InputValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly parse: InputParser<T>) {}

  transform(value: unknown): T {
    const result = this.parse(value);
    if (!result.ok) {
      throw new ValidationHttpException(result.fieldErrors);
    }

    return result.value;
  }
}
```

Nest 的 `PipeTransform` 会在 Controller 方法执行之前运行：参数校验通过时，Controller 拿到的是已经过裁剪、设好默认值、类型窄化后的 `T`；校验失败时直接抛出 `ValidationHttpException`，根本不会进入 Controller（后续业务 Service 也不会被触发）。

## 5. 更新 HTTP 异常过滤器

修改 `apps/core-api/src/common/http/http-exception.filter.ts`，完整内容：

```ts
import { STATUS_CODES } from 'node:http';
import {
  Catch,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Request } from 'express';
import { ensureRequestContext } from './request-context';
import type { HttpResponse } from './request-context';
import { ValidationHttpException } from './validation.exception';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<HttpResponse>();

    if (response.headersSent) {
      response.end();
      return;
    }

    const requestId = ensureRequestContext(request, response);
    response.setHeader('Cache-Control', 'no-store');

    if (exception instanceof ValidationHttpException) {
      response.locals.errorCode = exception.errorCode;
      response.status(400).json({
        code: exception.errorCode,
        message: 'Invalid request input',
        requestId,
        fieldErrors: exception.fieldErrors,
      });
      return;
    }

    const candidate =
      exception instanceof HttpException ? exception.getStatus() : 500;
    const status =
      Number.isInteger(candidate) && candidate >= 400 && candidate <= 599
        ? candidate
        : 500;
    const code = status === 500 ? 'INTERNAL_ERROR' : `HTTP_${status}`;

    response.locals.errorCode = code;

    const route = request.route as { path?: unknown } | undefined;
    if (
      request.method === 'GET' &&
      route?.path === '/health/ready' &&
      exception instanceof ServiceUnavailableException
    ) {
      response.status(503).json({ status: 'not_ready' });
      return;
    }

    response.status(status).json({
      code,
      message: STATUS_CODES[status] ?? 'Request failed',
      requestId,
    });
  }
}
```

注意两点细节：

- `response.setHeader('Cache-Control', 'no-store')` 提到了分支之前，因此校验错误响应和普通错误响应都会带上 `no-store`，不会被代理或浏览器缓存。
- `response.locals.errorCode = exception.errorCode` 让 03B 的 `finish` 监听把 `"VALIDATION_ERROR"` 写入完成日志，排障时能立刻区分“字段输入不合法（`VALIDATION_ERROR`）”与“JSON 语法坏了 / 业务抛出 `BadRequestException`（`HTTP_400`）”。

## 6. 手写输入校验 E2E 契约测试

新建 `apps/core-api/test/input-validation.e2e-spec.ts`，保留已有三个 E2E 文件：

```ts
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
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../src/app.module';
import {
  asPlainObject,
  findUnknownFields,
  parsePaginationQuery,
  readInt,
  readString,
} from '../src/common/http/input-validation';
import type {
  PaginationQuery,
  ValidationResult,
} from '../src/common/http/input-validation';
import { InputValidationPipe } from '../src/common/http/input-validation.pipe';
import { PrismaService } from '../src/database/prisma.service';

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
    @Body(new InputValidationPipe(parseDraftInput))
    payload: DraftInput,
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

  it('rejects repeated query parameters that Express parses as arrays', async () => {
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
    expect(JSON.stringify(response.body)).not.toContain('03C_PRIVATE_');
    expect(JSON.stringify(messages)).not.toContain('03C_PRIVATE_');
  });
});
```

这里只在测试模块里挂载了 `ValidationProbeController`，不往正式的 `AppModule` 增加调试接口——生产代码里不出现没有真实业务的假路由。7 个测试同时覆盖了：默认分页、Query 未知/越界/非整数、重复 Query 参数数组、Body 合法裁剪、越权字段与 `__proto__`、非对象 JSON 数组、超长/负数校验以及“响应与日志都不泄露 `03C_PRIVATE_`”。

## 7. 执行已有检查并做回归验证

完成 3 个新源码文件、1 个过滤器修改和 1 个新 E2E 文件后，在仓库根目录执行：

```sh
pnpm --filter @interview-forge/core-api run lint
pnpm --filter @interview-forge/core-api exec tsc --noEmit --incremental false
pnpm --filter @interview-forge/core-api run test
pnpm --filter @interview-forge/core-api run test:e2e
pnpm --filter @interview-forge/core-api run build
```

预期：`lint` 0 错误 0 警告、`tsc` 无输出报错、`build` 成功；默认单测 `1/1`、E2E 共 **19 个**（`1` 个根路由 + `4` 个健康检查 + `7` 个 HTTP 错误契约 + `7` 个输入校验）。

本课没有新增生产业务接口，但改过共享的 `HttpExceptionFilter`，建议在数据库运行时启动一次构建产物做回归检查：

```sh
docker compose --env-file infra/compose/.env -f infra/compose/compose.dev.yaml ps
NODE_ENV=test PORT=3001 pnpm --filter @interview-forge/core-api run start:prod
```

另一个终端检查现有契约未被破坏：

```sh
curl --max-time 15 -i http://127.0.0.1:3001/health/live
curl --max-time 15 -i http://127.0.0.1:3001/health/ready
curl --max-time 15 -i http://127.0.0.1:3001/03c-missing
```

预期前两条为 `200`（`alive` / `ready`），第三条为 `404` / `HTTP_404` / `requestId`；确认后 `Ctrl+C` 停止 API。

## 8. 完成标准与下一步

| 验收项 | 预期 |
| --- | --- |
| 文件 | 新增 3 个 `common/http` 文件、1 个 E2E 文件；修改 `http-exception.filter.ts` |
| 自动检查 | `lint`、`tsc`、`build`、1 个单测和 19 个 E2E 全部通过 |
| 校验契约 | 未知字段、非法类型、越界、数组 Query、非对象 JSON 均返回 `400` / `VALIDATION_ERROR` / `fieldErrors` |
| 隐私与日志 | `fieldErrors` 与完成日志均不回显输入值，`errorCode` 为 `VALIDATION_ERROR` |
| 回归兼容 | 03A 的健康检查、03B 的普通 `HTTP_400` 与 `404`/`500` 保持原契约 |

写完并验证通过后，把测试输出发给我复核；我确认后就正式收尾 2.7，并进入 **2.8：身份与独立设备会话**（届时也可以一起决定是否从 2.8 起在 `InputValidationPipe` 背后引入 `zod`）。
