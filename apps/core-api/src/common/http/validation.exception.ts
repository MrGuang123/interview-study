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
