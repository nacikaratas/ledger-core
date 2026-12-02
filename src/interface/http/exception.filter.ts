import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Response } from 'express';
import { DomainError, DomainErrorCode } from '../../domain/errors';

const STATUS_BY_CODE: Record<DomainErrorCode, number> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  UNBALANCED_ENTRY: 422,
  INSUFFICIENT_FUNDS: 422,
  CURRENCY_MISMATCH: 422,
  RATE_NOT_FOUND: 422,
  ACCOUNT_INACTIVE: 422,
  IDEMPOTENCY_MISMATCH: 422,
  CONFLICT: 409,
  ALREADY_REVERSED: 409,
};

interface Translated {
  status: number;
  body: { code: string; message: unknown; details: unknown };
  headers?: Record<string, string>;
}

interface PgError {
  code?: string;
  constraint?: string;
  message?: string;
}

/** Central error handling: one JSON error shape, domain + database errors mapped to statuses. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, body, headers } = this.translate(exception);
    if (status >= 500) this.logger.error(exception instanceof Error ? exception.stack : exception);
    if (headers) response.set(headers);
    response.status(status).json({ error: body });
  }

  private translate(exception: unknown): Translated {
    if (exception instanceof DomainError) {
      return {
        status: STATUS_BY_CODE[exception.code],
        body: { code: exception.code, message: exception.message, details: exception.details },
      };
    }
    if (exception instanceof HttpException) {
      const payload = exception.getResponse();
      const object =
        typeof payload === 'string' ? { message: payload } : (payload as Record<string, unknown>);
      return {
        status: exception.getStatus(),
        body: {
          code: (object.code as string) ?? exception.name,
          message: object.message,
          details: object.details,
        },
      };
    }
    const pg = exception as PgError;
    switch (pg?.code) {
      case '23505':
        return this.pg(409, 'CONFLICT', `Unique constraint violated: ${pg.constraint}`);
      case '23503':
        return this.pg(422, 'REFERENCE_VIOLATION', `Foreign key violated: ${pg.constraint}`);
      case '23514':
        return this.pg(422, 'CONSTRAINT_VIOLATION', pg.message ?? 'Check constraint violated');
      case '23001':
        return this.pg(409, 'IMMUTABLE_RECORD', pg.message ?? 'Ledger records are immutable');
      case '40001':
      case '40P01':
        return {
          ...this.pg(503, 'SERIALIZATION_FAILURE', 'Too much contention, please retry'),
          headers: { 'Retry-After': '1' },
        };
      default:
        return this.pg(500, 'INTERNAL', 'Internal server error');
    }
  }

  private pg(status: number, code: string, message: string): Translated {
    return { status, body: { code, message, details: undefined } };
  }
}
