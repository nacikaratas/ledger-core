import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AccountService } from '../../application/account-service';
import { JournalService } from '../../application/journal-service';
import { RateService } from '../../application/rate-service';
import { ReportService } from '../../application/report-service';
import { accountDto, entryDto } from './dto';
import {
  createAccountSchema,
  idempotencyKeySchema,
  postEntrySchema,
  reverseEntrySchema,
  setRateSchema,
  statementQuerySchema,
  trialBalanceQuerySchema,
  updateAccountSchema,
  uuidParam,
} from './schemas';
import { ZodPipe } from './zod.pipe';
import { Headers } from '@nestjs/common';

const ID = new ZodPipe(uuidParam);

@ApiTags('Accounts')
@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountService) {}

  @Post()
  @ApiOperation({ summary: 'Create an account in the chart of accounts' })
  @ApiBody({
    schema: {
      example: { code: '1000', name: 'Cash', type: 'asset', currency: 'TRY', noOverdraft: true },
    },
  })
  async create(@Body(new ZodPipe(createAccountSchema)) body: z.infer<typeof createAccountSchema>) {
    return accountDto(await this.accounts.create(body));
  }

  @Get()
  @ApiOperation({ summary: 'List the chart of accounts' })
  async list() {
    return (await this.accounts.list()).map(accountDto);
  }

  @Get(':id')
  async get(@Param('id', ID) id: string) {
    return accountDto(await this.accounts.get(id));
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update an account (optimistic locking)',
    description: 'Send the `version` you last read. A stale version returns 409.',
  })
  @ApiBody({ schema: { example: { version: 1, name: 'Cash & equivalents' } } })
  async update(
    @Param('id', ID) id: string,
    @Body(new ZodPipe(updateAccountSchema)) body: z.infer<typeof updateAccountSchema>,
  ) {
    const { version, ...patch } = body;
    return accountDto(await this.accounts.update(id, version, patch));
  }

  @Get(':id/balance')
  @ApiOperation({ summary: 'Current balance in the account currency' })
  balance(@Param('id', ID) id: string) {
    return this.accounts.balance(id);
  }

  @Get(':id/statement')
  @ApiOperation({
    summary: 'Account statement with running balance',
    description: 'Computed with a SQL window function (SUM() OVER).',
  })
  @ApiQuery({ name: 'from', required: false, example: '2026-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-31' })
  async statement(
    @Param('id', ID) id: string,
    @Query(new ZodPipe(statementQuerySchema)) query: z.infer<typeof statementQuerySchema>,
  ) {
    const { account, rows } = await this.accounts.statement(id, query);
    return {
      account: accountDto(account),
      lines: rows.map((r) => ({ ...r, postedAt: r.postedAt.toISOString() })),
    };
  }
}

@ApiTags('Journal')
@Controller('journal-entries')
export class JournalController {
  constructor(private readonly journal: JournalService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({
    summary: 'Post a balanced journal entry',
    description:
      'Debits must equal credits (in base currency). Send an `Idempotency-Key` header to make retries safe: ' +
      'a repeated key returns the original entry with `Idempotent-Replayed: true`.',
  })
  @ApiBody({
    schema: {
      example: {
        description: 'Customer payment',
        lines: [
          { accountId: '<cash-account-id>', direction: 'D', amount: '1500.0000' },
          { accountId: '<receivable-account-id>', direction: 'C', amount: '1500.0000' },
        ],
      },
    },
  })
  async post(
    @Body(new ZodPipe(postEntrySchema)) body: z.infer<typeof postEntrySchema>,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const idempotencyKey = new ZodPipe(idempotencyKeySchema).transform(rawKey, { type: 'custom' });
    const { entry, replayed } = await this.journal.post({ ...body, idempotencyKey });
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return entryDto(entry);
  }

  @Get(':id')
  async get(@Param('id', ID) id: string) {
    return entryDto(await this.journal.get(id));
  }

  @Post(':id/reverse')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Reverse an entry',
    description:
      'Entries are immutable. A correction is a new mirror entry linked to the original.',
  })
  @ApiBody({ schema: { example: { reason: 'Posted to the wrong account' } } })
  async reverse(
    @Param('id', ID) id: string,
    @Body(new ZodPipe(reverseEntrySchema)) body: z.infer<typeof reverseEntrySchema>,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const idempotencyKey = new ZodPipe(idempotencyKeySchema).transform(rawKey, { type: 'custom' });
    const { entry, replayed } = await this.journal.reverse(id, body.reason, idempotencyKey);
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return entryDto(entry);
  }
}

@ApiTags('Reports')
@Controller('reports/trial-balance')
export class ReportsController {
  constructor(private readonly reports: ReportService) {}

  @Get()
  @ApiOperation({
    summary: 'Trial balance',
    description:
      'Default: read from a materialized view (fast, as of the last refresh). `?live=true` aggregates the ledger now.',
  })
  @ApiQuery({ name: 'live', required: false, enum: ['true', 'false'] })
  async get(
    @Query(new ZodPipe(trialBalanceQuerySchema)) query: z.infer<typeof trialBalanceQuerySchema>,
  ) {
    const report = await this.reports.trialBalance(query.live);
    return { ...report, refreshedAt: report.refreshedAt?.toISOString() ?? null };
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'REFRESH MATERIALIZED VIEW CONCURRENTLY' })
  async refresh() {
    return { refreshedAt: (await this.reports.refreshTrialBalance()).toISOString() };
  }
}

@ApiTags('Exchange rates')
@Controller('exchange-rates')
export class RatesController {
  constructor(private readonly rates: RateService) {}

  @Get()
  @ApiParam({ name: 'currency', required: false })
  list(@Query('currency') currency?: string) {
    return this.rates.list(currency);
  }

  @Post()
  @ApiBody({ schema: { example: { currency: 'USD', rateDate: '2026-12-02', rate: '34.5000' } } })
  set(@Body(new ZodPipe(setRateSchema)) body: z.infer<typeof setRateSchema>) {
    return this.rates.set(body);
  }

  @Post('import/tcmb')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Import today's TCMB (Central Bank of Türkiye) rates" })
  importTcmb() {
    return this.rates.importLatest();
  }
}

@ApiTags('Health')
@Controller('health')
export class HealthController {
  @Get()
  health() {
    return { status: 'ok' };
  }
}
