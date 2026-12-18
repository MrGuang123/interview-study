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
