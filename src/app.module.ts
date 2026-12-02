import { DynamicModule, Module } from '@nestjs/common';
import { Kysely } from 'kysely';
import { AccountService } from './application/account-service';
import { JournalService } from './application/journal-service';
import { RateProvider, LedgerQueries, UnitOfWork } from './application/ports';
import { RateService } from './application/rate-service';
import { ReportService } from './application/report-service';
import { AppConfig } from './config';
import { Database } from './infrastructure/db/schema';
import { KyselyLedgerQueries } from './infrastructure/db/queries';
import { KyselyUnitOfWork } from './infrastructure/db/unit-of-work';
import { TcmbRateProvider } from './infrastructure/fx/tcmb-rate-provider';
import {
  AccountsController,
  HealthController,
  JournalController,
  RatesController,
  ReportsController,
} from './interface/http/controllers';

const DB = Symbol('DB');
const UOW = Symbol('UOW');
const QUERIES = Symbol('QUERIES');
const RATE_PROVIDER = Symbol('RATE_PROVIDER');

@Module({})
export class AppModule {
  /** Composition root: the only place where ports are bound to adapters. */
  static register(options: {
    config: AppConfig;
    db: Kysely<Database>;
    rateProvider?: RateProvider;
  }): DynamicModule {
    const { config, db } = options;
    return {
      module: AppModule,
      controllers: [
        AccountsController,
        JournalController,
        ReportsController,
        RatesController,
        HealthController,
      ],
      providers: [
        { provide: DB, useValue: db },
        {
          provide: UOW,
          useValue: new KyselyUnitOfWork(db, { maxRetries: config.SERIALIZABLE_MAX_RETRIES }),
        },
        { provide: QUERIES, useValue: new KyselyLedgerQueries(db) },
        {
          provide: RATE_PROVIDER,
          useValue: options.rateProvider ?? new TcmbRateProvider(config.TCMB_URL),
        },
        {
          provide: AccountService,
          inject: [UOW, QUERIES],
          useFactory: (uow: UnitOfWork, q: LedgerQueries) => new AccountService(uow, q),
        },
        {
          provide: JournalService,
          inject: [UOW],
          useFactory: (uow: UnitOfWork) => new JournalService(uow, config.BASE_CURRENCY),
        },
        {
          provide: ReportService,
          inject: [QUERIES],
          useFactory: (q: LedgerQueries) => new ReportService(q, config.BASE_CURRENCY),
        },
        {
          provide: RateService,
          inject: [UOW, RATE_PROVIDER],
          useFactory: (uow: UnitOfWork, p: RateProvider) =>
            new RateService(uow, p, config.BASE_CURRENCY),
        },
      ],
    };
  }
}
