// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { type Address, type Hex, isAddressEqual, zeroAddress } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { batched } from '#/domain/common/utils/batch';
import { toSecondsTimestamp } from '#/domain/common/utils/time';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import { SafeGuardManagerDecoder } from '#/modules/policies/domain/contracts/decoders/safe-guard-manager-decoder.helper';
import { SafePolicyGuardDecoder } from '#/modules/policies/domain/contracts/decoders/safe-policy-guard-decoder.helper';
import {
  ACTIVE_CONFIGURATION_REQUEST_STATUSES,
  type ConfigurationRequest,
} from '#/modules/policies/domain/entities/configuration-request.entity';
import type { PolicyIndexerRootEvents } from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { StoredConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import { getSafePolicyGuardDeployments } from '#/modules/policies/domain/policy-deployments.constants';
import { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import { ISafePolicyGuardRepository } from '#/modules/policies/domain/safe-policy-guard.repository.interface';
import { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import {
  isGuardRemoval,
  type RootCall,
  resolveConfigurationRequests,
} from '#/modules/policies/domain/utils/configuration-request-status.utils';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import {
  decodeConfigurations,
  queuedCalls,
} from '#/modules/policies/domain/utils/queued-calls.utils';
import { readTransactionQueue } from '#/modules/policies/routes/helpers/transaction-queue.helper';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { isTransactionNotFound } from '#/modules/safe/domain/helpers/queue-fallback-error.helper';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';

/** How many of a Safe's last executed transactions to check for unindexed applies and cancels. */
const EXECUTED_TRANSACTIONS_TO_SCAN = 20;

/**
 * Reads what the status of each stored configuration request depends on - its
 * Safe transaction, the Safe's nonce and queue, and the guard's root events -
 * and resolves it.
 */
@Injectable()
export class ConfigurationRequestsReader {
  private readonly batchSize: number;
  private readonly indexingGracePeriodMs: number;

  public constructor(
    @Inject(ISafePolicyGuardConfigurationRequestsRepository)
    private readonly configurationRequestsRepository: ISafePolicyGuardConfigurationRequestsRepository,
    @Inject(IPolicyIndexerRepository)
    private readonly policyIndexerRepository: IPolicyIndexerRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    private readonly multiSendDecoder: MultiSendDecoder,
    private readonly safePolicyGuardDecoder: SafePolicyGuardDecoder,
    private readonly safeGuardManagerDecoder: SafeGuardManagerDecoder,
    @Inject(ISafePolicyGuardRepository)
    private readonly safePolicyGuardRepository: ISafePolicyGuardRepository,
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {
    this.batchSize =
      configurationService.getOrThrow<number>('policies.batchSize');
    this.indexingGracePeriodMs = configurationService.getOrThrow<number>(
      'transactions.statusIndexingGracePeriodMs',
    );
  }

  /**
   * One item per stored request of {@link safes} that has a Safe transaction.
   * A Safe whose transactions could not be read is left out and logged.
   *
   * The Safes are read one after another, so that the upstream calls of each,
   * batched by `policies.batchSize`, stay within that cap.
   *
   * @param args.now Unix seconds.
   */
  public async read(args: {
    spaceId: Space['id'];
    safes: ReadonlyArray<SafeRef>;
    now: number;
  }): Promise<Array<ConfigurationRequest>> {
    const requests =
      await this.configurationRequestsRepository.findTransactionsBySafes({
        spaceId: args.spaceId,
        safes: args.safes,
      });
    const safes = args.safes.filter((safe) =>
      requests.some((request) => isOfSafe(request, safe)),
    );
    if (safes.length === 0) {
      return [];
    }

    const events = await this.rootEventsOrNone({
      spaceId: args.spaceId,
      safes,
    });
    const results = await batched(safes, 1, (safe) =>
      this.readSafe({
        safe,
        requests: requests.filter((request) => isOfSafe(request, safe)),
        events: eventsOf(events, safe),
        now: args.now,
      }),
    );

    return results.flatMap((result, index) => {
      if (result.status === 'fulfilled') {
        return result.value;
      }
      this.loggingService.warn({
        message: 'Could not read the configuration requests of a Safe',
        chainId: safes[index].chainId,
        safeAddress: safes[index].address,
        error: asError(result.reason).message,
      });
      return [];
    });
  }

  /**
   * The number of active requests - queued, processing, in the delay or ready
   * - of {@link safe} in the Space, what the per-Safe cap counts.
   *
   * Without the indexer, the Safe transactions alone decide: a queued one is
   * active, and so is a successful one executed less than its guard's
   * `DELAY + EXPIRY` ago. One whose guard or window cannot be read counts as
   * active. Throws when a Safe transaction cannot be read.
   *
   * @param args.now Unix seconds.
   */
  public async countActive(args: {
    spaceId: Space['id'];
    safe: SafeRef;
    now: number;
  }): Promise<number> {
    const requests =
      await this.configurationRequestsRepository.findTransactionsBySafes({
        spaceId: args.spaceId,
        safes: [args.safe],
      });
    if (requests.length === 0) {
      return 0;
    }

    let events: PolicyIndexerRootEvents;
    try {
      events = eventsOf(
        await this.policyIndexerRepository.getRootEvents({
          safes: [args.safe],
        }),
        args.safe,
      );
    } catch (error) {
      this.loggingService.warn({
        message:
          'Could not read the root events of a Safe, counting its active configuration requests from its transactions',
        chainId: args.safe.chainId,
        safeAddress: args.safe.address,
        error: asError(error).message,
      });
      return await this.countActiveWithoutIndexer({ ...args, requests });
    }

    const items = await this.readSafe({ ...args, requests, events });
    return items.filter((item) =>
      ACTIVE_CONFIGURATION_REQUEST_STATUSES.has(item.status),
    ).length;
  }

  private async countActiveWithoutIndexer(args: {
    safe: SafeRef;
    requests: ReadonlyArray<StoredConfigurationRequest>;
    now: number;
  }): Promise<number> {
    const [safeInfo, transactions] = await Promise.all([
      this.safeRepository.getSafe({
        chainId: args.safe.chainId,
        address: args.safe.address,
      }),
      this.requestTransactions(args.safe, args.requests),
    ]);
    const isActive = await Promise.all(
      args.requests.map(async (request) => {
        const transaction = transactions.get(request.safeTxHash);
        if (!transaction) {
          return false;
        }
        if (!transaction.isExecuted) {
          return transaction.nonce >= safeInfo.nonce;
        }
        if (transaction.isSuccessful === false) {
          return false;
        }
        // A setup is applied as it executes.
        if (
          this.setupGuardOf({
            chainId: args.safe.chainId,
            root: request.root,
            transaction,
          })
        ) {
          return false;
        }
        if (isGuardRemoval(request.configurations, args.safe)) {
          return this.isGuardOn({
            safe: args.safe,
            safeInfo,
            request,
            transaction,
          });
        }
        const closesAt = await this.windowEndOf({
          chainId: args.safe.chainId,
          root: request.root,
          transaction,
        });
        return closesAt === null || args.now < closesAt;
      }),
    );
    return isActive.filter(Boolean).length;
  }

  /**
   * Whether the guard {@link args.transaction} requested its removal on is
   * still on the Safe. An unknown guard counts as on, as an unknown window
   * counts as open.
   */
  private isGuardOn(args: {
    safe: SafeRef;
    safeInfo: Pick<Safe, 'guard' | 'moduleGuard'>;
    request: StoredConfigurationRequest;
    transaction: MultisigTransaction;
  }): boolean {
    const guard = this.requestedGuardOf({
      chainId: args.safe.chainId,
      root: args.request.root,
      transaction: args.transaction,
    });
    return (
      guard === null ||
      [args.safeInfo.guard, args.safeInfo.moduleGuard].some(
        (slot) => slot !== null && isAddressEqual(slot, guard),
      )
    );
  }

  /**
   * Unix seconds a request executed by {@link transaction} stops being
   * applicable: its execution plus the guard's `DELAY + EXPIRY`. `null` when
   * the guard or its window cannot be read.
   */
  private async windowEndOf(args: {
    chainId: string;
    root: Hex;
    transaction: MultisigTransaction;
  }): Promise<number | null> {
    const guard = this.requestedGuardOf(args);
    if (!(guard && args.transaction.executionDate)) {
      return null;
    }
    try {
      const { delay, expiry } = await this.safePolicyGuardRepository.getWindow({
        chainId: args.chainId,
        guard,
      });
      return (
        toSecondsTimestamp(args.transaction.executionDate) + delay + expiry
      );
    } catch (error) {
      this.loggingService.warn({
        message: 'Could not read the window of a SafePolicyGuard',
        chainId: args.chainId,
        guard,
        error: asError(error).message,
      });
      return null;
    }
  }

  /** The guard of each setup request, by safeTxHash. */
  private setupsOf(args: {
    chainId: string;
    requests: ReadonlyArray<StoredConfigurationRequest>;
    transactions: ReadonlyMap<Hex, MultisigTransaction>;
  }): Map<Hex, Address> {
    const setups = new Map<Hex, Address>();
    for (const request of args.requests) {
      const transaction = args.transactions.get(request.safeTxHash);
      const guard =
        transaction &&
        this.setupGuardOf({
          chainId: args.chainId,
          root: request.root,
          transaction,
        });
      if (guard) {
        setups.set(request.safeTxHash, guard);
      }
    }
    return setups;
  }

  /**
   * The known guard {@link transaction} calls `configureImmediately` on with
   * configurations whose root is {@link root}: a setup.
   */
  private setupGuardOf(args: {
    chainId: string;
    root: Hex;
    transaction: MultisigTransaction;
  }): Address | null {
    return this.guardCallOf({
      ...args,
      matches: (data) => {
        const configurations = decodeConfigurations({
          decoder: this.safePolicyGuardDecoder,
          data,
          functionName: 'configureImmediately',
        });
        return (
          configurations !== null &&
          configurationRoot(configurations) === args.root
        );
      },
    });
  }

  /** The known guard {@link transaction} requests {@link root} on. */
  private requestedGuardOf(args: {
    chainId: string;
    root: Hex;
    transaction: MultisigTransaction;
  }): Address | null {
    return this.guardCallOf({
      ...args,
      matches: (data) => {
        const decoded = this.safePolicyGuardDecoder.decodeFunctionData({
          data,
        });
        return (
          decoded.functionName === 'requestConfiguration' &&
          decoded.args[0].toLowerCase() === args.root
        );
      },
    });
  }

  /**
   * The known guard {@link transaction} makes a call on that {@link matches},
   * directly or one level inside a MultiSend. A call that does not decode
   * does not match.
   */
  private guardCallOf(args: {
    chainId: string;
    transaction: MultisigTransaction;
    matches: (data: Hex) => boolean;
  }): Address | null {
    const guards = getSafePolicyGuardDeployments(args.chainId);
    const call = queuedCalls({
      chainId: args.chainId,
      transaction: args.transaction,
      multiSendDecoder: this.multiSendDecoder,
    }).find((call) => {
      if (!guards.some((guard) => isAddressEqual(guard, call.to))) {
        return false;
      }
      try {
        return args.matches(call.data);
      } catch {
        return false;
      }
    });
    return call?.to ?? null;
  }

  /**
   * The root events of {@link safes}, or none when the indexer cannot be
   * read: an executed request then reads as processing, never as failed.
   */
  private async rootEventsOrNone(args: {
    spaceId: Space['id'];
    safes: ReadonlyArray<SafeRef>;
  }): Promise<PolicyIndexerRootEvents> {
    try {
      return await this.policyIndexerRepository.getRootEvents({
        safes: args.safes,
      });
    } catch (error) {
      this.loggingService.warn({
        message:
          'Could not read the root events, reporting executed configuration requests as processing',
        spaceId: args.spaceId,
        safeCount: args.safes.length,
        error: asError(error).message,
      });
      return {
        meta: [],
        roots: [],
        configured: [],
        applied: [],
        invalidated: [],
      };
    }
  }

  private async readSafe(args: {
    safe: SafeRef;
    requests: ReadonlyArray<StoredConfigurationRequest>;
    events: PolicyIndexerRootEvents;
    now: number;
  }): Promise<Array<ConfigurationRequest>> {
    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.safe.chainId,
      address: args.safe.address,
    });
    const [queue, transactions, executed] = await Promise.all([
      readTransactionQueue({
        safeRepository: this.safeRepository,
        loggingService: this.loggingService,
        chainId: args.safe.chainId,
        safeAddress: args.safe.address,
        safe: safeInfo,
      }),
      this.requestTransactions(args.safe, args.requests),
      this.lastExecutedTransactions(args),
    ]);
    const rejectedNonces = await this.rejectedNonces({
      safe: args.safe,
      safeNonce: safeInfo.nonce,
      transactions: [...transactions.values()],
    });

    return resolveConfigurationRequests({
      safe: args.safe,
      safeNonce: safeInfo.nonce,
      requests: args.requests,
      transactions,
      setups: this.setupsOf({
        chainId: args.safe.chainId,
        requests: args.requests,
        transactions,
      }),
      rejectedNonces,
      events: args.events,
      queuedCalls: this.rootCalls({
        chainId: args.safe.chainId,
        transactions: queue,
        events: args.events,
      }),
      executedCalls: this.rootCalls({
        chainId: args.safe.chainId,
        transactions: executed,
        events: args.events,
      }),
      guardSlots: {
        guard: slotValue(safeInfo.guard),
        moduleGuard: slotValue(safeInfo.moduleGuard),
      },
      guardRemovals: [...queue, ...executed].filter((transaction) =>
        this.isGuardRemoval({ safe: args.safe, transaction }),
      ),
      indexingGracePeriodMs: this.indexingGracePeriodMs,
      now: args.now,
    });
  }

  /**
   * The Safe transaction of each request, by safeTxHash. A transaction
   * neither service holds is left out, and its rows are deleted.
   */
  private async requestTransactions(
    safe: SafeRef,
    requests: ReadonlyArray<StoredConfigurationRequest>,
  ): Promise<Map<Hex, MultisigTransaction>> {
    const hashes = [...new Set(requests.map((request) => request.safeTxHash))];
    const results = await batched(hashes, this.batchSize, async (hash) => {
      try {
        return await this.safeRepository.getMultiSigTransaction({
          chainId: safe.chainId,
          safeTransactionHash: hash,
        });
      } catch (error) {
        if (isTransactionNotFound(error)) {
          await this.deleteIfTransactionDeleted({ safe, safeTxHash: hash });
          return null;
        }
        throw error;
      }
    });

    const transactions = new Map<Hex, MultisigTransaction>();
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        throw result.reason;
      }
      if (result.value) {
        transactions.set(hashes[index], result.value);
      }
    }
    return transactions;
  }

  /**
   * Deletes the rows of {@link args.safeTxHash} once neither the Queue
   * Service nor the Transaction Service holds it, read uncached: a cached 404
   * or a lagging service must not delete them. A failure keeps the rows.
   */
  private async deleteIfTransactionDeleted(args: {
    safe: SafeRef;
    safeTxHash: Hex;
  }): Promise<void> {
    try {
      const isDeleted = await this.safeRepository.isMultisigTransactionDeleted({
        chainId: args.safe.chainId,
        safeTxHash: args.safeTxHash,
      });
      if (isDeleted) {
        await this.configurationRequestsRepository.deleteByTransaction({
          chainId: args.safe.chainId,
          safeAddress: args.safe.address,
          safeTxHash: args.safeTxHash,
        });
      }
    } catch (error) {
      this.loggingService.warn({
        message:
          'Could not delete the configuration requests of a deleted Safe transaction',
        chainId: args.safe.chainId,
        safeAddress: args.safe.address,
        safeTxHash: args.safeTxHash,
        error: asError(error).message,
      });
    }
  }

  /**
   * The Safe's last executed transactions, when the indexer holds a request of
   * it, whose apply or cancel it may not have reached yet.
   */
  private async lastExecutedTransactions(args: {
    safe: SafeRef;
    events: PolicyIndexerRootEvents;
  }): Promise<ReadonlyArray<MultisigTransaction>> {
    if (args.events.configured.length === 0) {
      return [];
    }
    const page = await this.safeRepository.getMultisigTransactions({
      chainId: args.safe.chainId,
      safeAddress: args.safe.address,
      limit: EXECUTED_TRANSACTIONS_TO_SCAN,
    });
    return page.results;
  }

  /**
   * The nonces, among those of {@link transactions} the Safe has moved past
   * without executing them, at which a rejection was executed.
   */
  private async rejectedNonces(args: {
    safe: SafeRef;
    safeNonce: number;
    transactions: ReadonlyArray<MultisigTransaction>;
  }): Promise<Set<number>> {
    const nonces = [
      ...new Set(
        args.transactions
          .filter((tx) => !tx.isExecuted && tx.nonce < args.safeNonce)
          .map((tx) => tx.nonce),
      ),
    ];
    const results = await batched(nonces, this.batchSize, (nonce) =>
      this.safeRepository.getMultisigTransactions({
        chainId: args.safe.chainId,
        safeAddress: args.safe.address,
        nonce: nonce.toString(),
      }),
    );

    const rejected = new Set<number>();
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        throw result.reason;
      }
      const executed = result.value.results.find((tx) => tx.isExecuted);
      if (executed && isRejection(executed, args.safe.address)) {
        rejected.add(nonces[index]);
      }
    }
    return rejected;
  }

  /**
   * The `applyConfiguration` and `invalidateRoot` calls {@link transactions}
   * make on a known `SafePolicyGuard`. A call that does not decode is skipped.
   */
  private rootCalls(args: {
    chainId: string;
    transactions: ReadonlyArray<MultisigTransaction>;
    events: PolicyIndexerRootEvents;
  }): Array<RootCall> {
    const guards = [
      ...getSafePolicyGuardDeployments(args.chainId),
      ...args.events.roots.map((root) => root.guard),
    ];

    return args.transactions.flatMap((transaction) =>
      queuedCalls({
        chainId: args.chainId,
        transaction,
        multiSendDecoder: this.multiSendDecoder,
      }).flatMap((call): Array<RootCall> => {
        if (!guards.some((guard) => isAddressEqual(guard, call.to))) {
          return [];
        }
        const rootCall = this.rootCallOf({
          chainId: args.chainId,
          safeTxHash: transaction.safeTxHash,
          data: call.data,
        });
        return rootCall ? [{ ...rootCall, guard: call.to, transaction }] : [];
      }),
    );
  }

  /** Whether {@link transaction} calls `setGuard(0)` on its Safe. */
  private isGuardRemoval(args: {
    safe: SafeRef;
    transaction: MultisigTransaction;
  }): boolean {
    return queuedCalls({
      chainId: args.safe.chainId,
      transaction: args.transaction,
      multiSendDecoder: this.multiSendDecoder,
    }).some((call) => {
      if (
        !(
          isAddressEqual(call.to, args.safe.address) &&
          this.safeGuardManagerDecoder.helpers.isSetGuard(call.data)
        )
      ) {
        return false;
      }
      const decoded = this.safeGuardManagerDecoder.decodeFunctionData({
        data: call.data,
      });
      return isAddressEqual(decoded.args[0], zeroAddress);
    });
  }

  private rootCallOf(args: {
    chainId: string;
    safeTxHash: Hex;
    data: Hex;
  }): Pick<RootCall, 'kind' | 'root'> | null {
    const { data } = args;
    try {
      const decoded = this.safePolicyGuardDecoder.decodeFunctionData({ data });
      if (decoded.functionName === 'invalidateRoot') {
        return { kind: 'cancel', root: decoded.args[0].toLowerCase() as Hex };
      }
      const configurations = decodeConfigurations({
        decoder: this.safePolicyGuardDecoder,
        data,
        functionName: 'applyConfiguration',
      });
      return configurations
        ? { kind: 'apply', root: configurationRoot(configurations) }
        : null;
    } catch (error) {
      this.loggingService.debug({
        message: 'Could not decode a call to a SafePolicyGuard',
        chainId: args.chainId,
        safeTxHash: args.safeTxHash,
        error: asError(error).message,
      });
      return null;
    }
  }
}

function isOfSafe(request: StoredConfigurationRequest, safe: SafeRef): boolean {
  return (
    request.chainId === safe.chainId &&
    isAddressEqual(request.safeAddress, safe.address)
  );
}

/** The events of {@link safe}, from a read that covered several Safes. */
function eventsOf(
  events: PolicyIndexerRootEvents,
  safe: SafeRef,
): PolicyIndexerRootEvents {
  const isOf = (event: { chainId: string; safe: Address }): boolean =>
    event.chainId === safe.chainId && isAddressEqual(event.safe, safe.address);

  return {
    meta: events.meta.filter((meta) => meta.chainId === safe.chainId),
    roots: events.roots.filter(isOf),
    configured: events.configured.filter(isOf),
    applied: events.applied.filter(isOf),
    invalidated: events.invalidated.filter(isOf),
  };
}

/** Whether {@link transaction} is the empty self-call that rejects a nonce. */
function isRejection(transaction: MultisigTransaction, safe: Address): boolean {
  return (
    isAddressEqual(transaction.to, safe) &&
    (!transaction.data || transaction.data === '0x') &&
    BigInt(transaction.value) === BigInt(0) &&
    transaction.operation === Operation.CALL
  );
}

function slotValue(address: Address | null): Address | null {
  return address && !isAddressEqual(address, zeroAddress) ? address : null;
}
