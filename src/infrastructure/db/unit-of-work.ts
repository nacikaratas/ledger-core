import { Kysely, Transaction } from 'kysely';
import { LedgerTx, UnitOfWork } from '../../application/ports';
import { Database } from './schema';
import {
  KyselyAccountRepository,
  KyselyEntryRepository,
  KyselyIdempotencyRepository,
  KyselyRateRepository,
} from './repositories';

const SERIALIZATION_FAILURE = '40001';
const DEADLOCK_DETECTED = '40P01';
const MAX_BACKOFF_MS = 80;

export interface RetryOptions {
  maxRetries: number;
  sleep?: (ms: number) => Promise<void>;
}

/** True when re-running the whole transaction may succeed. */
export function isRetryable(error: unknown): boolean {
  const e = error as { code?: string; constraint?: string };
  if (e?.code === SERIALIZATION_FAILURE || e?.code === DEADLOCK_DETECTED) return true;
  // two requests racing with the same Idempotency-Key: the loser retries and replays the winner
  return e?.code === '23505' && e.constraint === 'idempotency_keys_pkey';
}

export class KyselyUnitOfWork implements UnitOfWork {
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly db: Kysely<Database>,
    private readonly options: RetryOptions,
  ) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async run<T>(work: (tx: LedgerTx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db
          .transaction()
          .setIsolationLevel('serializable')
          .execute((trx) => work(this.bind(trx)));
      } catch (error) {
        if (!isRetryable(error) || attempt >= this.options.maxRetries) throw error;
        // exponential backoff with full jitter keeps colliding transactions from re-colliding
        const ceiling = Math.min(MAX_BACKOFF_MS, 2 ** attempt * 4);
        await this.sleep(Math.random() * ceiling);
      }
    }
  }

  private bind(trx: Transaction<Database>): LedgerTx {
    return {
      accounts: new KyselyAccountRepository(trx),
      entries: new KyselyEntryRepository(trx),
      rates: new KyselyRateRepository(trx),
      idempotency: new KyselyIdempotencyRepository(trx),
    };
  }
}
