// SPDX-License-Identifier: FSL-1.1-MIT
import type { ILoggingService } from '#/logging/logging.interface';
import type { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type {
  ReadMonthEndSafe,
  UnavailableMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';

/** The result of one attempt to read a Safe. */
export type MonthEndSafeResult = ReadMonthEndSafe | UnavailableMonthEndSafe;

/** Holds back a request until the caller may send it. */
export type RequestThrottle = {
  run<T>(request: () => Promise<T>): Promise<T>;
};

/** Sends every request at once. */
export const UNTHROTTLED: RequestThrottle = {
  run: <T>(request: () => Promise<T>): Promise<T> => request(),
};

export const MonthEndReadSources = Symbol('MonthEndReadSources');

/** Where a session reads holdings from. */
export type MonthEndReadSources = {
  chainsRepository: IChainsRepository;
  portfolioRepository: IPortfolioRepository;
  balancesRepository: IBalancesRepository;
  loggingService: ILoggingService;
};

/** How a session reads. */
export type MonthEndReadOptions = {
  /** The mainnet chains Zerion supports; other chains use the Transaction Service. */
  zerionChainIds: Set<string>;
  /**
   * Zerion is on but its chain list is unknown, so every Safe is read from
   * the Transaction Service, without its positions.
   */
  isMissingZerionChains: boolean;
  /** Skip the cache, so the snapshot is what Zerion holds now. */
  isFresh: boolean;
  /** Retry a 429 response once; a 5xx response is always retried once. */
  retriesRateLimited: boolean;
  /** Applied to every Zerion request. */
  zerionThrottle: RequestThrottle;
  /** Applied to every Transaction Service request; may be the Zerion one. */
  txServiceThrottle: RequestThrottle;
};
