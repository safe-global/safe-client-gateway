// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import {
  type Address,
  encodeFunctionData,
  type Hex,
  isAddressEqual,
} from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { batched } from '#/domain/common/utils/batch';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import {
  SafePolicyGuardAbi,
  SafePolicyGuardDecoder,
} from '#/modules/policies/domain/contracts/decoders/safe-policy-guard-decoder.helper';
import type { ConfigurationRequest } from '#/modules/policies/domain/entities/configuration-request.entity';
import type { PolicyIndexerRootEvents } from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { StoredConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import { getSafePolicyGuardDeployments } from '#/modules/policies/domain/policy-deployments.constants';
import { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import { ISafePolicyGuardRepository } from '#/modules/policies/domain/safe-policy-guard.repository.interface';
import { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import {
  type GuardRequest,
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
type SafeReading = Omit<
  Parameters<typeof resolveConfigurationRequests>[0],
  'expiries' | 'indexingGracePeriodMs' | 'now'
>;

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
    @Inject(ISafePolicyGuardRepository)
    private readonly safePolicyGuardRepository: ISafePolicyGuardRepository,
    private readonly multiSendDecoder: MultiSendDecoder,
    private readonly safePolicyGuardDecoder: SafePolicyGuardDecoder,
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
   * A Safe whose transactions could not be read is left out and logged; a
   * failed read of a guard's `EXPIRY()` fails the whole read.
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
      }),
    );

    const items: Array<ConfigurationRequest> = [];
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        this.loggingService.warn({
          message: 'Could not read the configuration requests of a Safe',
          chainId: safes[index].chainId,
          safeAddress: safes[index].address,
          error: asError(result.reason).message,
        });
        continue;
      }
      const expiries = await this.expiries({
        chainId: safes[index].chainId,
        requests: result.value.requests,
        transactions: result.value.transactions,
      });
      items.push(
        ...resolveConfigurationRequests({
          ...result.value,
          expiries,
          indexingGracePeriodMs: this.indexingGracePeriodMs,
          now: args.now,
        }),
      );
    }
    return items;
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

  /** Everything an item of the Safe is resolved from, but its guards' expiries. */
  private async readSafe(args: {
    safe: SafeRef;
    requests: ReadonlyArray<StoredConfigurationRequest>;
    events: PolicyIndexerRootEvents;
  }): Promise<SafeReading> {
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
      this.requestTransactions(args.safe.chainId, args.requests),
      this.lastExecutedTransactions(args),
    ]);
    const requests = this.guardRequests({
      chainId: args.safe.chainId,
      requests: args.requests,
      transactions,
      events: args.events,
    });
    const rejectedNonces = await this.rejectedNonces({
      safe: args.safe,
      safeNonce: safeInfo.nonce,
      transactions: [...transactions.values()],
    });

    return {
      safe: args.safe,
      safeNonce: safeInfo.nonce,
      requests,
      transactions,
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
    };
  }

  /**
   * The Safe transaction of each request, by its safeTxHash. One that neither
   * service holds any more is absent.
   */
  private async requestTransactions(
    chainId: string,
    requests: ReadonlyArray<StoredConfigurationRequest>,
  ): Promise<Map<Hex, MultisigTransaction>> {
    const hashes = [...new Set(requests.map((request) => request.safeTxHash))];
    const results = await batched(hashes, this.batchSize, async (hash) => {
      try {
        return await this.safeRepository.getMultiSigTransaction({
          chainId,
          safeTransactionHash: hash,
        });
      } catch (error) {
        if (isTransactionNotFound(error)) {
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

  /** The `EXPIRY()` of the guard of each executed request, by guard. */
  private async expiries(args: {
    chainId: string;
    requests: ReadonlyArray<GuardRequest>;
    transactions: ReadonlyMap<Hex, MultisigTransaction>;
  }): Promise<Map<Address, number>> {
    const guards = [
      ...new Set(
        args.requests
          .filter(
            (request) => args.transactions.get(request.safeTxHash)?.isExecuted,
          )
          .map((request) => request.guard),
      ),
    ];
    const expiries = await Promise.all(
      guards.map((guard) =>
        this.safePolicyGuardRepository.getExpiry({
          chainId: args.chainId,
          guard,
        }),
      ),
    );
    return new Map(guards.map((guard, index) => [guard, expiries[index]]));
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
   * Each request with the guard its transaction calls
   * `requestConfiguration(root)` on. A request whose transaction neither
   * service holds is left out.
   */
  private guardRequests(args: {
    chainId: string;
    requests: ReadonlyArray<StoredConfigurationRequest>;
    transactions: ReadonlyMap<Hex, MultisigTransaction>;
    events: PolicyIndexerRootEvents;
  }): Array<GuardRequest> {
    const guards = knownGuards(args.chainId, args.events);

    return args.requests.flatMap((request) => {
      const transaction = args.transactions.get(request.safeTxHash);
      if (!transaction) {
        return [];
      }
      const expected = encodeFunctionData({
        abi: SafePolicyGuardAbi,
        functionName: 'requestConfiguration',
        args: [request.root],
      }).toLowerCase();
      const call = queuedCalls({
        chainId: args.chainId,
        transaction,
        multiSendDecoder: this.multiSendDecoder,
      }).find(
        ({ to, data }) =>
          data.toLowerCase() === expected &&
          guards.some((guard) => isAddressEqual(guard, to)),
      );
      return call ? [{ ...request, guard: call.to }] : [];
    });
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
    const guards = knownGuards(args.chainId, args.events);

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

/** The deployed `SafePolicyGuard`s of the chain, and those the indexer holds roots of. */
function knownGuards(
  chainId: string,
  events: PolicyIndexerRootEvents,
): Array<Address> {
  return [
    ...getSafePolicyGuardDeployments(chainId),
    ...events.roots.map((root) => root.guard),
  ];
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
