// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { ConsumeMessage } from 'amqplib';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import type { ILoggingService } from '#/logging/logging.interface';
import type { BalancesRepository } from '#/modules/balances/domain/balances.repository';
import type { BlockchainRepository } from '#/modules/blockchain/domain/blockchain.repository';
import type { ChainsRepository } from '#/modules/chains/domain/chains.repository';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { CollectiblesRepository } from '#/modules/collectibles/domain/collectibles.repository';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import { SafeDecoder } from '#/modules/contracts/domain/decoders/safe-decoder.helper';
import type { ICounterfactualSafesRepository } from '#/modules/counterfactual-safes/domain/counterfactual-safes.repository.interface';
import type { DelegatesV3Repository } from '#/modules/delegate/domain/v3/delegates.v3.repository';
import type { EarnRepository } from '#/modules/earn/domain/earn.repository';
import { EventCacheHelper } from '#/modules/hooks/domain/helpers/event-cache.helper';
import { HooksRepository } from '#/modules/hooks/domain/hooks.repository';
import { chainUpdateEventBuilder } from '#/modules/hooks/routes/entities/__tests__/chain-update.builder';
import { deletedMultisigTransactionEventBuilder } from '#/modules/hooks/routes/entities/__tests__/deleted-multisig-transaction.builder';
import { executedTransactionEventBuilder } from '#/modules/hooks/routes/entities/__tests__/executed-transaction.builder';
import { incomingTokenEventBuilder } from '#/modules/hooks/routes/entities/__tests__/incoming-token.builder';
import { moduleTransactionEventBuilder } from '#/modules/hooks/routes/entities/__tests__/module-transaction.builder';
import { newConfirmationEventBuilder } from '#/modules/hooks/routes/entities/__tests__/new-confirmation.builder';
import { pendingTransactionEventBuilder } from '#/modules/hooks/routes/entities/__tests__/pending-transaction.builder';
import { safeConfigUpdatedEventBuilder } from '#/modules/hooks/routes/entities/__tests__/safe-config-updated.builder';
import { safeCreatedEventBuilder } from '#/modules/hooks/routes/entities/__tests__/safe-created.build';
import { SafeConfigOwnerChanges } from '#/modules/hooks/routes/entities/schemas/safe-config-updated.schema';
import type { MessagesRepository } from '#/modules/messages/domain/messages.repository';
import type { IPushNotificationService } from '#/modules/notifications/domain/push/push-notification.service.interface';
import type { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import type { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import type { QueuesRepository } from '#/modules/queues/domain/queues-repository';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { SafeRepository } from '#/modules/safe/domain/safe.repository';
import type { SafeAppsRepository } from '#/modules/safe-apps/domain/safe-apps.repository';
import type { StakingRepository } from '#/modules/staking/domain/staking.repository';
import type { TransactionsRepository } from '#/modules/transactions/domain/transactions.repository';
import type { ZerionCacheService } from '#/modules/zerion/datasources/zerion-cache.service';

const mockBalancesRepository = vi.mocked({
  clearApi: vi.fn(),
  clearBalances: vi.fn(),
} as MockedObject<BalancesRepository>);

const mockBlockchainRepository = vi.mocked({
  clearApi: vi.fn(),
} as MockedObject<BlockchainRepository>);

const mockChainsRepository = vi.mocked({
  getChain: vi.fn(),
  getChains: vi.fn(),
  clearChain: vi.fn(),
  clearChainV2: vi.fn(),
  isSupportedChain: vi.fn(),
} as MockedObject<ChainsRepository>);

const mockCollectiblesRepository = vi.mocked({
  clearCollectibles: vi.fn(),
} as MockedObject<CollectiblesRepository>);

const mockDelegatesRepository = vi.mocked({
  clearDelegates: vi.fn(),
} as MockedObject<DelegatesV3Repository>);

const mockMessagesRepository = vi.mocked({
  clearMessages: vi.fn(),
} as unknown as MockedObject<MessagesRepository>);

const mockSafeAppsRepository = vi.mocked({
  clearSafeApps: vi.fn(),
} as MockedObject<SafeAppsRepository>);

const mockZerionCache = vi.mocked({
  invalidate: vi.fn(),
} as MockedObject<ZerionCacheService>);

const mockSafeRepository = vi.mocked({
  clearTransfers: vi.fn(),
  clearMultisigTransaction: vi.fn(),
  clearAllExecutedTransactions: vi.fn(),
  clearMultisigTransactions: vi.fn(),
  clearModuleTransactions: vi.fn(),
  clearIncomingTransfers: vi.fn(),
  clearSafe: vi.fn(),
  clearIsSafe: vi.fn(),
  clearSpaceTransactionQueues: vi.fn(),
  clearSafesByOwner: vi.fn(),
  getSafe: vi.fn(),
  isMultisigTransactionDeleted: vi.fn(),
} as MockedObject<SafeRepository>);

const mockStakingRepository = vi.mocked({
  clearApi: vi.fn(),
  clearStakes: vi.fn(),
} as MockedObject<StakingRepository>);

const mockEarnRepository = vi.mocked({
  clearApi: vi.fn(),
  clearStakes: vi.fn(),
} as MockedObject<EarnRepository>);

const mockTransactionsRepository = vi.mocked({
  clearApi: vi.fn(),
} as MockedObject<TransactionsRepository>);

const mockLoggingService = vi.mocked({
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>);

const mockPolicyIndexerRepository = vi.mocked({
  getState: vi.fn(),
  clearState: vi.fn(),
} as MockedObject<IPolicyIndexerRepository>);

const mockConfigurationRequestsRepository = vi.mocked({
  deleteByTransaction: vi.fn(),
} as unknown as MockedObject<ISafePolicyGuardConfigurationRequestsRepository>);

const mockQueuesRepository = vi.mocked({
  subscribe: vi.fn(),
} as MockedObject<QueuesRepository>);

const mockConfigurationService = vi.mocked({
  getOrThrow: vi.fn(),
} as MockedObject<IConfigurationService>);

const mockPushNotificationService = vi.mocked({
  enqueueEvent: vi.fn(),
} as MockedObject<IPushNotificationService>);

const mockCounterfactualSafesRepository = vi.mocked({
  markAsDeployed: vi.fn(),
} as MockedObject<ICounterfactualSafesRepository>);

describe('HooksRepository (Unit)', () => {
  let hooksRepository: HooksRepository;
  let fakeCacheService: FakeCacheService;
  let eventCacheHelper: EventCacheHelper;

  beforeEach(() => {
    vi.clearAllMocks();

    fakeCacheService = new FakeCacheService();
    eventCacheHelper = buildEventCacheHelper();
    mockPushNotificationService.enqueueEvent.mockResolvedValue();
    hooksRepository = new HooksRepository(
      mockLoggingService,
      mockQueuesRepository,
      mockConfigurationService,
      mockPushNotificationService,
      eventCacheHelper,
      mockCounterfactualSafesRepository,
    );
  });

  function buildEventCacheHelper(): EventCacheHelper {
    return new EventCacheHelper(
      mockBalancesRepository,
      mockBlockchainRepository,
      mockChainsRepository,
      mockCollectiblesRepository,
      mockDelegatesRepository,
      mockMessagesRepository,
      mockPolicyIndexerRepository,
      mockConfigurationRequestsRepository,
      mockZerionCache,
      mockSafeAppsRepository,
      mockSafeRepository,
      mockStakingRepository,
      mockEarnRepository,
      mockTransactionsRepository,
      mockLoggingService,
      fakeCacheService,
      new SafeDecoder(),
      new MultiSendDecoder(mockLoggingService),
    );
  }

  describe('Space transaction queue', () => {
    const queueEvents = [
      ['PENDING_MULTISIG_TRANSACTION', pendingTransactionEventBuilder],
      ['NEW_CONFIRMATION', newConfirmationEventBuilder],
      ['EXECUTED_MULTISIG_TRANSACTION', executedTransactionEventBuilder],
      ['DELETED_MULTISIG_TRANSACTION', deletedMultisigTransactionEventBuilder],
    ] as const;

    it.each(queueEvents)(
      'should clear the queue of every Space holding the Safe on %s',
      async (_, builder) => {
        const event = builder().build();

        await buildEventCacheHelper().onEventClearCache(event);

        expect(
          mockSafeRepository.clearSpaceTransactionQueues,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            chainId: event.chainId,
            address: event.address,
          }),
        );
      },
    );

    it('should not clear the queue of a Space on an event that leaves the queue as it is', async () => {
      await buildEventCacheHelper().onEventClearCache(
        incomingTokenEventBuilder().build(),
      );

      expect(
        mockSafeRepository.clearSpaceTransactionQueues,
      ).not.toHaveBeenCalled();
    });

    it('should clear the Safe on SAFE_CREATED so a Space queue loads it', async () => {
      const event = safeCreatedEventBuilder().build();
      mockSafeRepository.getSafe.mockResolvedValue(safeBuilder().build());

      await buildEventCacheHelper().onEventClearCache(event);

      expect(mockSafeRepository.clearSafe).toHaveBeenCalledWith(event);
      expect(
        mockSafeRepository.clearSpaceTransactionQueues,
      ).not.toHaveBeenCalled();
    });
  });

  describe('Policy configuration requests of a deleted transaction', () => {
    afterEach(() => {
      mockSafeRepository.clearMultisigTransaction.mockReset();
      mockSafeRepository.isMultisigTransactionDeleted.mockReset();
      mockConfigurationRequestsRepository.deleteByTransaction.mockReset();
    });

    it('should delete the rows once neither service finds the transaction, after clearing its cache', async () => {
      const event = deletedMultisigTransactionEventBuilder().build();
      mockSafeRepository.clearMultisigTransaction.mockResolvedValue();
      mockSafeRepository.isMultisigTransactionDeleted.mockResolvedValue(true);

      await buildEventCacheHelper().onEventClearCache(event);

      expect(
        mockSafeRepository.isMultisigTransactionDeleted,
      ).toHaveBeenCalledExactlyOnceWith({
        chainId: event.chainId,
        safeTxHash: event.safeTxHash,
      });
      expect(
        mockSafeRepository.clearMultisigTransaction.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mockSafeRepository.isMultisigTransactionDeleted.mock
          .invocationCallOrder[0],
      );
      expect(
        mockConfigurationRequestsRepository.deleteByTransaction,
      ).toHaveBeenCalledExactlyOnceWith({
        chainId: event.chainId,
        safeAddress: event.address,
        safeTxHash: event.safeTxHash,
      });
    });

    it('should keep the rows of a transaction still queued or executed', async () => {
      const event = deletedMultisigTransactionEventBuilder().build();
      mockSafeRepository.clearMultisigTransaction.mockResolvedValue();
      mockSafeRepository.isMultisigTransactionDeleted.mockResolvedValue(false);

      await buildEventCacheHelper().onEventClearCache(event);

      expect(
        mockConfigurationRequestsRepository.deleteByTransaction,
      ).not.toHaveBeenCalled();
    });

    it('should keep the rows and log when the transaction cannot be looked up', async () => {
      const event = deletedMultisigTransactionEventBuilder().build();
      const error = new Error(faker.lorem.sentence());
      mockSafeRepository.clearMultisigTransaction.mockResolvedValue();
      mockSafeRepository.isMultisigTransactionDeleted.mockRejectedValue(error);

      await buildEventCacheHelper().onEventClearCache(event);

      expect(
        mockConfigurationRequestsRepository.deleteByTransaction,
      ).not.toHaveBeenCalled();
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        message:
          'Could not delete the policy configuration requests of a deleted transaction',
        chainId: event.chainId,
        safeTxHash: event.safeTxHash,
        error: error.message,
      });
    });

    it('should not look the transaction up when its cache cannot be cleared', async () => {
      const event = deletedMultisigTransactionEventBuilder().build();
      mockSafeRepository.clearMultisigTransaction.mockRejectedValue(
        new Error(faker.lorem.sentence()),
      );

      await expect(
        buildEventCacheHelper().onEventClearCache(event),
      ).rejects.toThrow();

      expect(
        mockSafeRepository.isMultisigTransactionDeleted,
      ).not.toHaveBeenCalled();
      expect(
        mockConfigurationRequestsRepository.deleteByTransaction,
      ).not.toHaveBeenCalled();
    });

    it('should log a failure to delete the rows', async () => {
      const event = deletedMultisigTransactionEventBuilder().build();
      const error = new Error(faker.lorem.sentence());
      mockSafeRepository.clearMultisigTransaction.mockResolvedValue();
      mockSafeRepository.isMultisigTransactionDeleted.mockResolvedValue(true);
      mockConfigurationRequestsRepository.deleteByTransaction.mockRejectedValue(
        error,
      );

      await buildEventCacheHelper().onEventClearCache(event);

      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({ error: error.message }),
      );
    });
  });

  it('should forget the policy state of a safe after a policy change', async () => {
    // Every policy change is a Safe transaction.
    const chain = chainBuilder().build();
    const event = executedTransactionEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(true);

    await hooksRepository.onEvent(event);

    expect(mockPolicyIndexerRepository.clearState).toHaveBeenCalledWith({
      chainId: event.chainId,
      safeAddress: event.address,
    });
  });

  it('should forget the policy state of a safe after a module transaction', async () => {
    // An allowance transfer moves what a spending limit has left, without
    // changing any configuration.
    const chain = chainBuilder().build();
    const event = moduleTransactionEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(true);

    await hooksRepository.onEvent(event);

    expect(mockPolicyIndexerRepository.clearState).toHaveBeenCalledWith({
      chainId: event.chainId,
      safeAddress: event.address,
    });
  });

  it('should not forget the policy state on an unrelated event', async () => {
    const chain = chainBuilder().build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(true);

    await hooksRepository.onEvent(
      incomingTokenEventBuilder().with('chainId', chain.chainId).build(),
    );

    expect(mockPolicyIndexerRepository.clearState).not.toHaveBeenCalled();
  });

  it('should process events for known chains and memoize the chain lookup', async () => {
    const chain = chainBuilder().build();
    const event = incomingTokenEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(true);

    // same event 3 times
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);

    // only one call to isSupportedChain
    expect(mockChainsRepository.isSupportedChain).toHaveBeenCalledTimes(1);
    expect(mockChainsRepository.isSupportedChain).toHaveBeenCalledWith(
      event.chainId,
    );

    // 3 calls to repositories
    expect(mockBalancesRepository.clearBalances).toHaveBeenCalledTimes(3);
    expect(mockCollectiblesRepository.clearCollectibles).toHaveBeenCalledTimes(
      3,
    );
    expect(
      mockSafeRepository.clearAllExecutedTransactions,
    ).toHaveBeenCalledTimes(3);
    expect(mockSafeRepository.clearMultisigTransactions).toHaveBeenCalledTimes(
      3,
    );
    expect(mockSafeRepository.clearTransfers).toHaveBeenCalledTimes(3);
    expect(mockSafeRepository.clearIncomingTransfers).toHaveBeenCalledTimes(3);
  });

  it('should process CHAIN_UPDATE events for unsupported chains', async () => {
    const chain = chainBuilder().build();
    const event = chainUpdateEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(false);
    mockChainsRepository.clearChain.mockResolvedValue();
    mockChainsRepository.clearChainV2.mockResolvedValue();

    // same event 3 times
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);

    // 3 calls to isSupportedChain
    expect(mockChainsRepository.isSupportedChain).toHaveBeenCalledTimes(3);
    expect(mockChainsRepository.isSupportedChain).toHaveBeenCalledWith(
      event.chainId,
    );

    // 3 calls to repositories
    expect(mockChainsRepository.clearChain).toHaveBeenCalledTimes(3);
    expect(mockChainsRepository.clearChainV2).toHaveBeenCalledTimes(3);
    expect(mockBlockchainRepository.clearApi).toHaveBeenCalledTimes(3);
    expect(mockStakingRepository.clearApi).toHaveBeenCalledTimes(3);
    expect(mockEarnRepository.clearApi).toHaveBeenCalledTimes(3);
    expect(mockTransactionsRepository.clearApi).toHaveBeenCalledTimes(3);
    expect(mockBalancesRepository.clearApi).toHaveBeenCalledTimes(3);
  });

  it('should clear the chain lookup cache on a CHAIN_UPDATE event', async () => {
    const chain = chainBuilder().build();
    const event = incomingTokenEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(true);
    mockChainsRepository.clearChain.mockResolvedValue();
    mockChainsRepository.clearChainV2.mockResolvedValue();

    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(
      chainUpdateEventBuilder().with('chainId', chain.chainId).build(),
    );
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);

    // 2 calls to isSupportedChain
    expect(mockChainsRepository.isSupportedChain).toHaveBeenCalledTimes(2);

    // 5 calls to repositories
    expect(mockBalancesRepository.clearBalances).toHaveBeenCalledTimes(5);
    expect(mockCollectiblesRepository.clearCollectibles).toHaveBeenCalledTimes(
      5,
    );
    expect(
      mockSafeRepository.clearAllExecutedTransactions,
    ).toHaveBeenCalledTimes(5);
    expect(mockSafeRepository.clearMultisigTransactions).toHaveBeenCalledTimes(
      5,
    );
    expect(mockSafeRepository.clearTransfers).toHaveBeenCalledTimes(5);
    expect(mockSafeRepository.clearIncomingTransfers).toHaveBeenCalledTimes(5);
  });

  it('should not process events for unknown chains', async () => {
    const chain = chainBuilder().build();
    const event = incomingTokenEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(false);

    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);

    // only one call to isSupportedChain
    expect(mockChainsRepository.isSupportedChain).toHaveBeenCalledTimes(1);

    // event not processed, no calls to repositories
    expect(mockBalancesRepository.clearBalances).not.toHaveBeenCalled();
    expect(mockCollectiblesRepository.clearCollectibles).not.toHaveBeenCalled();
    expect(
      mockSafeRepository.clearAllExecutedTransactions,
    ).not.toHaveBeenCalled();
    expect(mockSafeRepository.clearMultisigTransactions).not.toHaveBeenCalled();
    expect(mockSafeRepository.clearTransfers).not.toHaveBeenCalled();
    expect(mockSafeRepository.clearIncomingTransfers).not.toHaveBeenCalled();
  });

  it('should store the unsupported chain events and log them after UNSUPPORTED_EVENTS_LOG_INTERVAL', async () => {
    const chain = chainBuilder().build();
    const chains = pageBuilder<typeof chain>().with('results', [chain]).build();
    const event = incomingTokenEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    const cacheKey = `${chain.chainId}_unsupported_chain_event`;
    mockChainsRepository.isSupportedChain.mockResolvedValue(false);
    mockChainsRepository.getChains.mockResolvedValue(chains);

    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);
    await hooksRepository.onEvent(event);

    await expect(fakeCacheService.getCounter(cacheKey)).resolves.toEqual(3);
    expect(mockLoggingService.warn).not.toHaveBeenCalled();
    await eventCacheHelper.logUnsupportedEvents();
    expect(mockLoggingService.warn).toHaveBeenCalledTimes(1);
    expect(mockLoggingService.warn).toHaveBeenCalledWith({
      type: 'unsupported_chain_event',
      chainId: chain.chainId,
      count: 3,
    });
    // cache should be cleared after logging
    await expect(fakeCacheService.getCounter(cacheKey)).resolves.toBeNull();
  });

  it('should store the unsupported chain events for several chains and log them after UNSUPPORTED_EVENTS_LOG_INTERVAL', async () => {
    const chains = [
      chainBuilder().with('chainId', '1').build(),
      chainBuilder().with('chainId', '2').build(),
    ];
    const chainsPage = pageBuilder<(typeof chains)[0]>()
      .with('results', chains)
      .build();
    const events = [
      incomingTokenEventBuilder().with('chainId', chains[0].chainId).build(),
      incomingTokenEventBuilder().with('chainId', chains[1].chainId).build(),
    ];
    const cacheKeys = [
      `${chains[0].chainId}_unsupported_chain_event`,
      `${chains[1].chainId}_unsupported_chain_event`,
    ];
    mockChainsRepository.isSupportedChain.mockResolvedValue(false);
    mockChainsRepository.getChains.mockResolvedValue(chainsPage);

    await hooksRepository.onEvent(events[0]);
    await hooksRepository.onEvent(events[0]);
    await hooksRepository.onEvent(events[1]);
    await hooksRepository.onEvent(events[1]);
    await hooksRepository.onEvent(events[0]);
    await hooksRepository.onEvent(events[0]);
    await hooksRepository.onEvent(events[1]);

    await expect(fakeCacheService.getCounter(cacheKeys[0])).resolves.toEqual(4);
    await expect(fakeCacheService.getCounter(cacheKeys[1])).resolves.toEqual(3);
    expect(mockLoggingService.warn).not.toHaveBeenCalled();
    await eventCacheHelper.logUnsupportedEvents();
    expect(mockLoggingService.warn).toHaveBeenCalledTimes(2);
    expect(mockLoggingService.warn).toHaveBeenCalledWith({
      type: 'unsupported_chain_event',
      chainId: chains[0].chainId,
      count: 4,
    });
    expect(mockLoggingService.warn).toHaveBeenCalledWith({
      type: 'unsupported_chain_event',
      chainId: chains[1].chainId,
      count: 3,
    });
    // cache should be cleared after logging
    await expect(fakeCacheService.getCounter(cacheKeys[0])).resolves.toBeNull();
    await expect(fakeCacheService.getCounter(cacheKeys[1])).resolves.toBeNull();
  });

  it('should call enqueueEvent for supported chain events', async () => {
    const chain = chainBuilder().build();
    const event = incomingTokenEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(true);

    await hooksRepository.onEvent(event);

    expect(mockPushNotificationService.enqueueEvent).toHaveBeenCalledTimes(1);
    expect(mockPushNotificationService.enqueueEvent).toHaveBeenCalledWith(
      event,
    );
  });

  it('should not throw if enqueueEvent rejects', async () => {
    const chain = chainBuilder().build();
    const event = incomingTokenEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(true);
    mockPushNotificationService.enqueueEvent.mockRejectedValue(
      new Error('Queue unavailable'),
    );

    await expect(hooksRepository.onEvent(event)).resolves.not.toThrow();

    expect(mockPushNotificationService.enqueueEvent).toHaveBeenCalledTimes(1);
  });

  it('should not call enqueueEvent for unsupported chain events', async () => {
    const chain = chainBuilder().build();
    const event = incomingTokenEventBuilder()
      .with('chainId', chain.chainId)
      .build();
    mockChainsRepository.isSupportedChain.mockResolvedValue(false);

    await hooksRepository.onEvent(event);

    expect(mockPushNotificationService.enqueueEvent).not.toHaveBeenCalled();
  });
  describe('SAFE_CREATED', () => {
    it('should mark the counterfactual Safe as deployed and log it', async () => {
      const chain = chainBuilder().build();
      const event = safeCreatedEventBuilder()
        .with('chainId', chain.chainId)
        .build();
      mockChainsRepository.isSupportedChain.mockResolvedValue(true);
      mockCounterfactualSafesRepository.markAsDeployed.mockResolvedValue(true);

      await hooksRepository.onEvent(event);

      expect(
        mockCounterfactualSafesRepository.markAsDeployed,
      ).toHaveBeenCalledWith({
        chainId: event.chainId,
        address: event.address,
      });
      expect(mockLoggingService.info).toHaveBeenCalledWith({
        message: 'Marked counterfactual Safe as deployed',
        chainId: event.chainId,
        address: event.address,
      });
    });

    it('should not log when no undeployed counterfactual Safe exists', async () => {
      const chain = chainBuilder().build();
      const event = safeCreatedEventBuilder()
        .with('chainId', chain.chainId)
        .build();
      mockChainsRepository.isSupportedChain.mockResolvedValue(true);
      mockCounterfactualSafesRepository.markAsDeployed.mockResolvedValue(false);

      await hooksRepository.onEvent(event);

      expect(mockLoggingService.info).not.toHaveBeenCalled();
    });

    it('should log the failure and still clear the Safe existence cache if marking rejects', async () => {
      const chain = chainBuilder().build();
      const event = safeCreatedEventBuilder()
        .with('chainId', chain.chainId)
        .build();
      const error = new Error(faker.lorem.sentence());
      mockChainsRepository.isSupportedChain.mockResolvedValue(true);
      mockCounterfactualSafesRepository.markAsDeployed.mockRejectedValue(error);

      await expect(hooksRepository.onEvent(event)).resolves.not.toThrow();

      expect(mockLoggingService.error).toHaveBeenCalledWith({
        message: 'Failed to mark counterfactual Safe as deployed',
        chainId: event.chainId,
        address: event.address,
        error: error.message,
      });
      expect(mockSafeRepository.clearIsSafe).toHaveBeenCalledWith(event);
    });

    it('should not mark a counterfactual Safe on other events', async () => {
      const chain = chainBuilder().build();
      mockChainsRepository.isSupportedChain.mockResolvedValue(true);

      await hooksRepository.onEvent(
        executedTransactionEventBuilder()
          .with('chainId', chain.chainId)
          .build(),
      );

      expect(
        mockCounterfactualSafesRepository.markAsDeployed,
      ).not.toHaveBeenCalled();
    });

    it('should not mark a counterfactual Safe for an unsupported chain', async () => {
      const chain = chainBuilder().build();
      mockChainsRepository.isSupportedChain.mockResolvedValue(false);

      await hooksRepository.onEvent(
        safeCreatedEventBuilder().with('chainId', chain.chainId).build(),
      );

      expect(
        mockCounterfactualSafesRepository.markAsDeployed,
      ).not.toHaveBeenCalled();
    });
  });

  describe('Safes of an owner', () => {
    it.each(SafeConfigOwnerChanges)(
      'should clear the Safes of the owner on a %s change',
      async (change) => {
        const event = safeConfigUpdatedEventBuilder()
          .with('change', change)
          .build();

        await buildEventCacheHelper().onEventClearCache(event);

        expect(
          mockSafeRepository.clearSafesByOwner,
        ).toHaveBeenCalledExactlyOnceWith({
          chainId: event.chainId,
          ownerAddress: event.data.owner,
        });
      },
    );

    it.each([
      'CHANGED_THRESHOLD',
      'ENABLED_MODULE',
      'DISABLED_MODULE',
      'CHANGED_GUARD',
      'CHANGED_MODULE_GUARD',
      'CHANGED_FALLBACK_HANDLER',
      'CHANGED_MASTER_COPY',
    ])(
      'should not clear the Safes of any owner on a %s change',
      async (change) => {
        const event = safeConfigUpdatedEventBuilder()
          .with('change', change)
          .build();

        await buildEventCacheHelper().onEventClearCache(event);

        expect(mockSafeRepository.clearSafesByOwner).not.toHaveBeenCalled();
      },
    );

    it('should clear the Safes of every owner of a created Safe after clearing the Safe', async () => {
      const event = safeCreatedEventBuilder().build();
      const safe = safeBuilder()
        .with(
          'owners',
          faker.helpers.multiple(
            () => getAddress(faker.finance.ethereumAddress()),
            { count: { min: 1, max: 5 } },
          ),
        )
        .build();
      mockSafeRepository.getSafe.mockResolvedValue(safe);

      await buildEventCacheHelper().onEventClearCache(event);

      expect(mockSafeRepository.clearSafe).toHaveBeenCalledBefore(
        mockSafeRepository.getSafe,
      );
      expect(mockSafeRepository.getSafe).toHaveBeenCalledExactlyOnceWith(event);
      expect(mockSafeRepository.clearSafesByOwner).toHaveBeenCalledTimes(
        safe.owners.length,
      );
      for (const ownerAddress of safe.owners) {
        expect(mockSafeRepository.clearSafesByOwner).toHaveBeenCalledWith({
          chainId: event.chainId,
          ownerAddress,
        });
      }
    });

    it('should log, clear the Safe again and clear the rest if reading the created Safe fails', async () => {
      const event = safeCreatedEventBuilder().build();
      const error = new Error(faker.lorem.sentence());
      mockSafeRepository.getSafe.mockRejectedValue(error);

      await buildEventCacheHelper().onEventClearCache(event);

      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        message: 'Failed to clear the Safes of the owners of a created Safe',
        chainId: event.chainId,
        address: event.address,
        error: error.message,
      });
      expect(mockSafeRepository.clearSafe).toHaveBeenCalledTimes(2);
      expect(mockSafeRepository.clearSafe).toHaveBeenNthCalledWith(2, event);
      expect(mockSafeRepository.clearSafesByOwner).not.toHaveBeenCalled();
      expect(mockSafeRepository.clearIsSafe).toHaveBeenCalledWith(event);
      expect(mockZerionCache.invalidate).toHaveBeenCalledWith(
        event.address,
        event.type,
      );
    });
  });

  describe('queue messages', () => {
    async function consume(body: string): Promise<void> {
      let onMessage: ((msg: ConsumeMessage) => Promise<void>) | undefined;
      mockQueuesRepository.subscribe.mockImplementation((_queueName, fn) => {
        onMessage = fn;
        return Promise.resolve();
      });
      await hooksRepository.onModuleInit();
      if (!onMessage) {
        throw new Error('HooksRepository did not subscribe to the queue');
      }
      await onMessage({
        content: Buffer.from(body),
      } as ConsumeMessage);
    }

    it('should log a rejected event with the fields the monitor reads', async () => {
      const type = faker.word.sample();
      const chainId = faker.string.numeric();

      await consume(JSON.stringify({ type, chainId }));

      expect(mockLoggingService.error).toHaveBeenCalledWith({
        type: 'HOOK_EVENT_INVALID',
        event_type: type,
        chain_id: chainId,
        reason: expect.stringContaining('Invalid discriminator value'),
      });
      expect(mockPushNotificationService.enqueueEvent).not.toHaveBeenCalled();
    });

    it('should log a message that is not an event object', async () => {
      await consume(JSON.stringify(faker.word.words()));

      expect(mockLoggingService.error).toHaveBeenCalledWith({
        type: 'HOOK_EVENT_INVALID',
        event_type: undefined,
        chain_id: undefined,
        reason: expect.any(String),
      });
      expect(mockPushNotificationService.enqueueEvent).not.toHaveBeenCalled();
    });

    it('should log a message that is not JSON', async () => {
      await consume(faker.word.words());

      expect(mockLoggingService.error).toHaveBeenCalledWith({
        type: 'HOOK_EVENT_INVALID',
        event_type: undefined,
        chain_id: undefined,
        reason: expect.any(String),
      });
      expect(mockPushNotificationService.enqueueEvent).not.toHaveBeenCalled();
    });
  });
});
