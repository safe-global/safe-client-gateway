// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import { ZodError } from 'zod';
import { LimitReachedError } from '#/datasources/network/entities/errors/limit-reached.error';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import { getTxServiceTrusted } from '#/modules/balances/domain/trusted-token-list.helper';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import {
  type MonthEndHolding,
  MonthEndReadError,
  type MonthEndSafeIdentity,
  MonthEndSafeSource,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type {
  MonthEndReadOptions,
  MonthEndReadSources,
  MonthEndSafeResult,
} from '#/modules/month-end-reading/domain/entities/month-end-read.entity';
import {
  holdingsFromBalances,
  holdingsFromPortfolio,
} from '#/modules/month-end-reading/domain/month-end-holdings.mapper';
import type { PortfolioSnapshot } from '#/modules/portfolio/domain/entities/portfolio-snapshot.entity';
import { sumFiatBalances } from '#/modules/portfolio/domain/portfolio-totals';

/** The upstream answered 429; a later retry may pass. */
function isUpstreamRateLimited(error: unknown): boolean {
  return (
    error instanceof DataSourceError &&
    error.code === HttpStatus.TOO_MANY_REQUESTS
  );
}

/**
 * The upstream or the gateway's own outbound limit refused the request. The
 * gateway's {@link LimitReachedError} refuses a retry at once, so only the
 * upstream case may be retried.
 */
function isRateLimited(error: unknown): boolean {
  return error instanceof LimitReachedError || isUpstreamRateLimited(error);
}

function isServerError(error: unknown): boolean {
  return (
    error instanceof DataSourceError &&
    (error.code ?? HttpStatus.SERVICE_UNAVAILABLE) >=
      HttpStatus.INTERNAL_SERVER_ERROR
  );
}

/** A code for the payload; never a message, which can hold an address. */
function toReadError(error: unknown): MonthEndReadError {
  if (isRateLimited(error)) {
    return MonthEndReadError.RateLimited;
  }
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return MonthEndReadError.InvalidResponse;
  }
  if (error instanceof DataSourceError) {
    return MonthEndReadError.UpstreamError;
  }
  return MonthEndReadError.ReadFailed;
}

/**
 * One run of reads: the Safes of one capture run, or of one live report. It
 * fetches one Zerion snapshot per address and currency, throttles each
 * upstream and counts the 429 responses.
 */
export class MonthEndReadSession {
  private readonly snapshots = new Map<string, Promise<PortfolioSnapshot>>();
  private rateLimited = 0;

  constructor(
    private readonly sources: MonthEndReadSources,
    private readonly options: MonthEndReadOptions,
  ) {}

  /** Whether the Safes are read without the Zerion chain list. */
  public get isMissingZerionChains(): boolean {
    return this.options.isMissingZerionChains;
  }

  /** The responses with status 429 so far, for the run report. */
  public get rateLimitedResponses(): number {
    return this.rateLimited;
  }

  /**
   * Reads the holdings of one Safe: from a Zerion snapshot on the chains
   * Zerion supports, from the Transaction Service elsewhere.
   *
   * @returns the read Safe, or an unavailable one with an error code; it
   *   never throws
   */
  public async read(args: {
    safe: MonthEndSafeIdentity;
    fiatCode: string;
  }): Promise<MonthEndSafeResult> {
    const { chainId, address, name } = args.safe;
    try {
      const chain = await this.sources.chainsRepository.getChain(chainId);
      const isOnZerion = this.options.zerionChainIds.has(chain.chainId);
      const holdings = isOnZerion
        ? await this.readFromZerion({ ...args, chain })
        : await this.readFromTxService({ ...args, chain });
      return {
        chainId,
        address,
        name,
        status: MonthEndSafeStatus.Read,
        source: isOnZerion
          ? MonthEndSafeSource.Zerion
          : MonthEndSafeSource.TxService,
        fetchedAt: new Date().toISOString(),
        total: sumFiatBalances(holdings.map(({ value }) => value)),
        holdings,
      };
    } catch (error) {
      return this.toUnavailable(args.safe, error);
    }
  }

  private toUnavailable(
    safe: MonthEndSafeIdentity,
    error: unknown,
  ): MonthEndSafeResult {
    const readError = toReadError(error);
    this.sources.loggingService.warn({
      type: LogType.MonthEndCaptureError,
      event: 'Safe unavailable',
      chainId: safe.chainId,
      error: readError,
      errorName: error instanceof Error ? error.name : typeof error,
      statusCode: error instanceof DataSourceError ? error.code : undefined,
    });
    return {
      chainId: safe.chainId,
      address: safe.address,
      name: safe.name,
      status: MonthEndSafeStatus.Unavailable,
      error: readError,
      attemptedAt: new Date().toISOString(),
    };
  }

  private async readFromZerion(args: {
    chain: Chain;
    safe: MonthEndSafeIdentity;
    fiatCode: string;
  }): Promise<Array<MonthEndHolding>> {
    const key = `${args.safe.address}:${args.fiatCode}`;
    let snapshot = this.snapshots.get(key);
    if (!snapshot) {
      snapshot = this.withRetry(() =>
        this.options.zerionThrottle.run(() =>
          this.sources.portfolioRepository.getPortfolioSnapshot({
            address: args.safe.address,
            fiatCode: args.fiatCode,
            trusted: true,
            isTestnet: false,
            fresh: this.options.isFresh,
          }),
        ),
      );
      this.snapshots.set(key, snapshot);
      // A failed fetch is not kept, so a later Safe at the address tries again.
      snapshot.catch(() => {
        if (this.snapshots.get(key) === snapshot) {
          this.snapshots.delete(key);
        }
      });
    }
    return holdingsFromPortfolio({
      portfolio: await snapshot,
      chainId: args.chain.chainId,
    });
  }

  private async readFromTxService(args: {
    chain: Chain;
    safe: MonthEndSafeIdentity;
    fiatCode: string;
  }): Promise<Array<MonthEndHolding>> {
    const balances = await this.withRetry(() =>
      this.options.txServiceThrottle.run(() =>
        this.sources.balancesRepository.getBalances({
          chain: args.chain,
          safeAddress: args.safe.address,
          fiatCode: args.fiatCode,
          trusted: getTxServiceTrusted({ chain: args.chain, trusted: true }),
        }),
      ),
    );
    return holdingsFromBalances({ balances, chain: args.chain });
  }

  private isRetryable(error: unknown): boolean {
    if (isUpstreamRateLimited(error)) {
      return this.options.retriesRateLimited;
    }
    return isServerError(error);
  }

  private async withRetry<T>(request: () => Promise<T>): Promise<T> {
    const counted = async (): Promise<T> => {
      try {
        return await request();
      } catch (error) {
        if (isRateLimited(error)) {
          this.rateLimited++;
        }
        throw error;
      }
    };
    try {
      return await counted();
    } catch (error) {
      if (!this.isRetryable(error)) {
        throw error;
      }
      return await counted();
    }
  }
}
