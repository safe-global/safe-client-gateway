// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import {
  type Address,
  encodeFunctionData,
  getAddress,
  type Hex,
  toFunctionSelector,
  zeroAddress,
} from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import {
  applyConfigurationEncoder,
  configureImmediatelyEncoder,
  invalidateRootEncoder,
  requestConfigurationEncoder,
} from '#/modules/policies/domain/contracts/__tests__/encoders/safe-policy-guard-encoder.builder';
import {
  SafeGuardManagerAbi,
  SafeGuardManagerDecoder,
} from '#/modules/policies/domain/contracts/decoders/safe-guard-manager-decoder.helper';
import { SafePolicyGuardDecoder } from '#/modules/policies/domain/contracts/decoders/safe-policy-guard-decoder.helper';
import { policyConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/policy-configuration.builder';
import { storedConfigurationRequestBuilder } from '#/modules/policies/domain/entities/__tests__/stored-configuration-request.builder';
import { ConfigurationRequestStatus } from '#/modules/policies/domain/entities/configuration-request.entity';
import {
  policyIndexerConfigurationRootBuilder,
  policyIndexerRootConfiguredBuilder,
  policyIndexerRootEventBuilder,
} from '#/modules/policies/domain/entities/indexer/__tests__/configuration-root.builder';
import type {
  PolicyIndexerRootConfigured,
  PolicyIndexerRootEvents,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { StoredConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
import { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import {
  getPolicyContracts,
  getPolicyTypeOfContract,
  getSafePolicyGuardDeployments,
  POLICY_ENGINE_CHAIN_IDS,
} from '#/modules/policies/domain/policy-deployments.constants';
import type { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import type { ISafePolicyGuardRepository } from '#/modules/policies/domain/safe-policy-guard.repository.interface';
import type { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import { ConfigurationRequestsReader } from '#/modules/policies/routes/helpers/configuration-requests-reader.helper';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

const CHAIN_ID = faker.helpers.arrayElement([...POLICY_ENGINE_CHAIN_IDS]);
const GUARD = faker.helpers.arrayElement(
  getSafePolicyGuardDeployments(CHAIN_ID),
);

const ALLOW_POLICY = getPolicyContracts(CHAIN_ID).find(
  (contract) =>
    getPolicyTypeOfContract(CHAIN_ID, contract) === PolicyType.Allow,
) as Address;

const configurationRequestsRepository = {
  findTransactionsBySafes: vi.fn(),
  deleteByTransaction: vi.fn(),
} as MockedObject<
  Pick<
    ISafePolicyGuardConfigurationRequestsRepository,
    'findTransactionsBySafes' | 'deleteByTransaction'
  >
>;
const policyIndexerRepository = {
  getRootEvents: vi.fn(),
} as MockedObject<Pick<IPolicyIndexerRepository, 'getRootEvents'>>;
const safeRepository = {
  getSafe: vi.fn(),
  getTransactionQueue: vi.fn(),
  getMultiSigTransaction: vi.fn(),
  getMultisigTransactions: vi.fn(),
  isMultisigTransactionDeleted: vi.fn(),
} as MockedObject<
  Pick<
    ISafeRepository,
    | 'getSafe'
    | 'getTransactionQueue'
    | 'getMultiSigTransaction'
    | 'getMultisigTransactions'
    | 'isMultisigTransactionDeleted'
  >
>;
const safePolicyGuardRepository = {
  getWindow: vi.fn(),
} as MockedObject<ISafePolicyGuardRepository>;
const loggingService = {
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
} as MockedObject<ILoggingService>;

function hash(): Hex {
  return faker.string.hexadecimal({ length: 64, casing: 'lower' }) as Hex;
}

describe('ConfigurationRequestsReader', () => {
  const now = Math.floor(Date.now() / 1_000);
  let reader: ConfigurationRequestsReader;
  let spaceId: number;
  let safeNonce: number;

  beforeEach(() => {
    vi.resetAllMocks();
    const configurationService = new FakeConfigurationService();
    configurationService.set(
      'policies.batchSize',
      faker.number.int({ min: 1, max: 5 }),
    );
    configurationService.set(
      'transactions.statusIndexingGracePeriodMs',
      faker.number.int({ min: 1_000, max: 60_000 }),
    );
    reader = new ConfigurationRequestsReader(
      configurationRequestsRepository as MockedObject<ISafePolicyGuardConfigurationRequestsRepository>,
      policyIndexerRepository as MockedObject<IPolicyIndexerRepository>,
      safeRepository as MockedObject<ISafeRepository>,
      new MultiSendDecoder(loggingService),
      new SafePolicyGuardDecoder(),
      new SafeGuardManagerDecoder(),
      safePolicyGuardRepository,
      configurationService,
      loggingService,
    );
    spaceId = faker.number.int({ min: 1 });
    safeNonce = faker.number.int({ min: 10, max: 1_000 });
  });

  function safeRef(): SafeRef {
    return {
      chainId: CHAIN_ID,
      address: getAddress(faker.finance.ethereumAddress()),
    };
  }

  function storedRequest(safe: SafeRef): StoredConfigurationRequest {
    return storedConfigurationRequestBuilder()
      .with('chainId', safe.chainId)
      .with('safeAddress', safe.address)
      .build();
  }

  /** A request allowing the Safe's own guard setters: a removal. */
  function removalRequest(safe: SafeRef): StoredConfigurationRequest {
    return {
      ...storedRequest(safe),
      configurations: ['setGuard(address)', 'setModuleGuard(address)'].map(
        (signature) =>
          policyConfigurationBuilder()
            .with('target', safe.address)
            .with('selector', toFunctionSelector(`function ${signature}`))
            .with('operation', Operation.CALL)
            .with('policy', ALLOW_POLICY)
            .build(),
      ),
    };
  }

  function transactionOf(
    safe: SafeRef,
    safeTxHash: Hex,
    overrides: Partial<MultisigTransaction> = {},
  ): MultisigTransaction {
    return {
      ...multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('safeTxHash', safeTxHash)
        .with('nonce', safeNonce)
        .with('isExecuted', false)
        .with('isSuccessful', null)
        .with('blockNumber', null)
        .with('transactionHash', null)
        .with('executionDate', null)
        .build(),
      ...overrides,
    };
  }

  function noEvents(): PolicyIndexerRootEvents {
    return {
      meta: [],
      roots: [],
      configured: [],
      applied: [],
      invalidated: [],
    };
  }

  /** {@link transactions} by safeTxHash; any other is not found. */
  function withTransactions(transactions: Array<MultisigTransaction>): void {
    safeRepository.getMultiSigTransaction.mockImplementation(
      ({ safeTransactionHash }) => {
        const transaction = transactions.find(
          (tx) => tx.safeTxHash === safeTransactionHash,
        );
        return transaction
          ? Promise.resolve(transaction)
          : Promise.reject(
              new DataSourceError('Not found', HttpStatus.NOT_FOUND),
            );
      },
    );
  }

  function withQueue(queue: Array<MultisigTransaction>): void {
    safeRepository.getTransactionQueue.mockResolvedValue(
      pageBuilder<MultisigTransaction>()
        .with('results', queue)
        .with('next', null)
        .build(),
    );
  }

  function withExecuted(executed: Array<MultisigTransaction>): void {
    safeRepository.getMultisigTransactions.mockResolvedValue(
      pageBuilder<MultisigTransaction>()
        .with('results', executed)
        .with('next', null)
        .build(),
    );
  }

  function arrange(args: {
    requests: Array<StoredConfigurationRequest>;
    transactions: Array<MultisigTransaction>;
    queue?: Array<MultisigTransaction>;
    events?: PolicyIndexerRootEvents;
  }): void {
    configurationRequestsRepository.findTransactionsBySafes.mockResolvedValue(
      args.requests,
    );
    policyIndexerRepository.getRootEvents.mockResolvedValue(
      args.events ?? noEvents(),
    );
    safeRepository.getSafe.mockImplementation(({ address }) =>
      Promise.resolve(
        safeBuilder().with('address', address).with('nonce', safeNonce).build(),
      ),
    );
    withTransactions(args.transactions);
    withQueue(args.queue ?? []);
    withExecuted([]);
  }

  it('should read nothing upstream when no request is stored', async () => {
    configurationRequestsRepository.findTransactionsBySafes.mockResolvedValue(
      [],
    );

    await expect(
      reader.read({ spaceId, safes: [safeRef()], now }),
    ).resolves.toEqual([]);

    expect(policyIndexerRepository.getRootEvents).not.toHaveBeenCalled();
    expect(safeRepository.getSafe).not.toHaveBeenCalled();
  });

  it('should read the events of only the Safes that have requests', async () => {
    const safe = safeRef();
    const request = storedRequest(safe);
    arrange({
      requests: [request],
      transactions: [transactionOf(safe, request.safeTxHash)],
    });

    const items = await reader.read({
      spaceId,
      safes: [safeRef(), safe, safeRef()],
      now,
    });

    expect(
      configurationRequestsRepository.findTransactionsBySafes,
    ).toHaveBeenCalledWith({
      spaceId,
      safes: [expect.anything(), safe, expect.anything()],
    });
    expect(policyIndexerRepository.getRootEvents).toHaveBeenCalledWith({
      safes: [safe],
    });
    expect(safeRepository.getSafe).toHaveBeenCalledTimes(1);
    expect(items).toEqual([
      expect.objectContaining({
        safeTxHash: request.safeTxHash,
        status: ConfigurationRequestStatus.Queued,
      }),
    ]);
  });

  describe('a transaction the Transaction Service does not hold', () => {
    it('should leave it out and delete its rows once neither service holds it', async () => {
      const safe = safeRef();
      const kept = storedRequest(safe);
      const gone = storedRequest(safe);
      arrange({
        requests: [kept, gone],
        transactions: [transactionOf(safe, kept.safeTxHash)],
      });
      safeRepository.isMultisigTransactionDeleted.mockResolvedValue(true);

      const items = await reader.read({ spaceId, safes: [safe], now });

      expect(items.map((item) => item.safeTxHash)).toEqual([kept.safeTxHash]);
      expect(safeRepository.isMultisigTransactionDeleted).toHaveBeenCalledTimes(
        1,
      );
      expect(safeRepository.isMultisigTransactionDeleted).toHaveBeenCalledWith({
        chainId: safe.chainId,
        safeTxHash: gone.safeTxHash,
      });
      expect(
        configurationRequestsRepository.deleteByTransaction,
      ).toHaveBeenCalledExactlyOnceWith({
        chainId: safe.chainId,
        safeAddress: safe.address,
        safeTxHash: gone.safeTxHash,
      });
    });

    it('should keep its rows while a service still holds it', async () => {
      const safe = safeRef();
      const request = storedRequest(safe);
      arrange({ requests: [request], transactions: [] });
      safeRepository.isMultisigTransactionDeleted.mockResolvedValue(false);

      await expect(
        reader.read({ spaceId, safes: [safe], now }),
      ).resolves.toEqual([]);
      expect(
        configurationRequestsRepository.deleteByTransaction,
      ).not.toHaveBeenCalled();
    });

    it('should keep its rows, and still answer, when the deletion cannot be confirmed', async () => {
      const safe = safeRef();
      const request = storedRequest(safe);
      arrange({ requests: [request], transactions: [] });
      safeRepository.isMultisigTransactionDeleted.mockRejectedValue(
        new DataSourceError('Unavailable', HttpStatus.SERVICE_UNAVAILABLE),
      );

      await expect(
        reader.read({ spaceId, safes: [safe], now }),
      ).resolves.toEqual([]);
      expect(
        configurationRequestsRepository.deleteByTransaction,
      ).not.toHaveBeenCalled();
      expect(loggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            'Could not delete the configuration requests of a deleted Safe transaction',
          safeTxHash: request.safeTxHash,
        }),
      );
    });
  });

  it('should leave out the Safe whose transactions could not be read, and report the others', async () => {
    const failing = safeRef();
    const healthy = safeRef();
    const failingRequest = storedRequest(failing);
    const healthyRequest = storedRequest(healthy);
    arrange({
      requests: [failingRequest, healthyRequest],
      transactions: [transactionOf(healthy, healthyRequest.safeTxHash)],
    });
    safeRepository.getMultiSigTransaction.mockImplementation(
      ({ safeTransactionHash }) =>
        safeTransactionHash === healthyRequest.safeTxHash
          ? Promise.resolve(transactionOf(healthy, healthyRequest.safeTxHash))
          : Promise.reject(
              new DataSourceError(
                'Unavailable',
                HttpStatus.SERVICE_UNAVAILABLE,
              ),
            ),
    );

    const items = await reader.read({
      spaceId,
      safes: [failing, healthy],
      now,
    });

    expect(items.map((item) => item.safeTxHash)).toEqual([
      healthyRequest.safeTxHash,
    ]);
    expect(loggingService.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Could not read the configuration requests of a Safe',
        chainId: failing.chainId,
        safeAddress: failing.address,
      }),
    );
  });

  it('should report executed requests as processing when the indexer cannot be read', async () => {
    const safe = safeRef();
    const [queued, executed] = [storedRequest(safe), storedRequest(safe)];
    arrange({
      requests: [queued, executed],
      transactions: [
        transactionOf(safe, queued.safeTxHash),
        transactionOf(safe, executed.safeTxHash, {
          nonce: safeNonce - 1,
          isExecuted: true,
          isSuccessful: true,
          blockNumber: faker.number.int({ min: 1 }),
          transactionHash: hash(),
        }),
      ],
    });
    policyIndexerRepository.getRootEvents.mockRejectedValue(
      new DataSourceError('Unavailable', HttpStatus.SERVICE_UNAVAILABLE),
    );

    const items = await reader.read({ spaceId, safes: [safe], now });

    expect(
      items.map(({ safeTxHash, status }) => ({ safeTxHash, status })),
    ).toEqual([
      {
        safeTxHash: queued.safeTxHash,
        status: ConfigurationRequestStatus.Queued,
      },
      {
        safeTxHash: executed.safeTxHash,
        status: ConfigurationRequestStatus.Processing,
      },
    ]);
    expect(loggingService.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Could not read the root events, reporting executed configuration requests as processing',
      }),
    );
  });

  describe('a transaction the Safe moved past', () => {
    /** A queued request at a nonce the Safe moved past, where {@link executed} ran. */
    function arrangePassedNonce(
      safe: SafeRef,
      executed: MultisigTransaction,
    ): void {
      const request = storedRequest(safe);
      arrange({
        requests: [request],
        transactions: [
          transactionOf(safe, request.safeTxHash, { nonce: safeNonce - 1 }),
        ],
      });
      safeRepository.getMultisigTransactions.mockResolvedValue(
        pageBuilder<MultisigTransaction>()
          .with('results', [executed])
          .with('next', null)
          .build(),
      );
    }

    function rejectionOf(
      safe: SafeRef,
      overrides: Partial<MultisigTransaction> = {},
    ): MultisigTransaction {
      return {
        ...multisigTransactionBuilder()
          .with('nonce', safeNonce - 1)
          .with('isExecuted', true)
          .build(),
        to: safe.address,
        data: null,
        value: '0',
        operation: Operation.CALL,
        ...overrides,
      };
    }

    it('should report it as rejected when a rejection executed at its nonce', async () => {
      const safe = safeRef();
      arrangePassedNonce(safe, rejectionOf(safe));

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.status).toBe(ConfigurationRequestStatus.Rejected);
      expect(safeRepository.getMultisigTransactions).toHaveBeenCalledWith({
        chainId: safe.chainId,
        safeAddress: safe.address,
        nonce: (safeNonce - 1).toString(),
      });
    });

    it.each([
      ['carries data', { data: hash() }],
      [
        'moves value',
        { value: faker.string.numeric({ length: 3, exclude: ['0'] }) },
      ],
      ['delegatecalls', { operation: Operation.DELEGATE }],
      [
        'calls another address',
        { to: getAddress(faker.finance.ethereumAddress()) },
      ],
    ])(
      'should report it as replaced when the executed transaction %s',
      async (_, overrides) => {
        const safe = safeRef();
        arrangePassedNonce(safe, rejectionOf(safe, overrides));

        const [item] = await reader.read({ spaceId, safes: [safe], now });

        expect(item.status).toBe(ConfigurationRequestStatus.Replaced);
      },
    );

    it('should judge only the executed transaction at the nonce', async () => {
      const safe = safeRef();
      arrangePassedNonce(safe, rejectionOf(safe));
      safeRepository.getMultisigTransactions.mockResolvedValue(
        pageBuilder<MultisigTransaction>()
          .with('results', [
            rejectionOf(safe, { isExecuted: false }),
            rejectionOf(safe, { data: hash() }),
          ])
          .with('next', null)
          .build(),
      );

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.status).toBe(ConfigurationRequestStatus.Replaced);
    });
  });

  it('should resolve each Safe from its own events when two Safes request the same root', async () => {
    const [applied, pending] = [safeRef(), safeRef()];
    const configurations = [policyConfigurationBuilder().build()];
    const requests = [applied, pending].map((safe) => ({
      ...storedRequest(safe),
      configurations,
      root: configurationRoot(configurations),
    }));
    const transactions = requests.map((request, index) =>
      transactionOf([applied, pending][index], request.safeTxHash, {
        nonce: safeNonce - 1,
        isExecuted: true,
        isSuccessful: true,
        blockNumber: faker.number.int({ min: 1, max: 1_000_000 }),
        transactionHash: hash(),
      }),
    );
    const configured = transactions.map((transaction, index) =>
      policyIndexerRootConfiguredBuilder()
        .with('chainId', CHAIN_ID)
        .with('safe', [applied, pending][index].address)
        .with('guard', GUARD)
        .with('root', requests[index].root)
        .with('blockNumber', transaction.blockNumber as number)
        .with('logIndex', 0)
        .with('transactionHash', transaction.transactionHash as Hex)
        .with('readyAt', now - 1)
        .build(),
    );
    const apply = policyIndexerRootEventBuilder()
      .with('chainId', CHAIN_ID)
      .with('safe', applied.address)
      .with('guard', GUARD)
      .with('root', requests[0].root)
      .with('blockNumber', (transactions[0].blockNumber as number) + 1)
      .with('executedAt', now)
      .build();
    arrange({
      requests,
      transactions,
      events: { ...noEvents(), configured, applied: [apply] },
    });

    const items = await reader.read({
      spaceId,
      safes: [applied, pending],
      now,
    });

    expect(
      items.map(({ safe, status }) => ({ safe: safe.address, status })),
    ).toEqual([
      { safe: applied.address, status: ConfigurationRequestStatus.Applied },
      { safe: pending.address, status: ConfigurationRequestStatus.Ready },
    ]);
  });

  describe('queued calls of a root', () => {
    function arrangeExecutedRequest(): {
      safe: SafeRef;
      request: StoredConfigurationRequest;
    } {
      const safe = safeRef();
      const request = storedRequest(safe);
      const transaction = transactionOf(safe, request.safeTxHash, {
        nonce: safeNonce - 1,
        isExecuted: true,
        isSuccessful: true,
        blockNumber: faker.number.int({ min: 1, max: 1_000_000 }),
        transactionHash: hash(),
      });
      const configured = policyIndexerRootConfiguredBuilder()
        .with('chainId', safe.chainId)
        .with('safe', safe.address)
        .with('guard', GUARD)
        .with('root', request.root)
        .with('blockNumber', transaction.blockNumber as number)
        .with('transactionHash', transaction.transactionHash as Hex)
        .with('readyAt', now - 1)
        .build();
      arrange({
        requests: [request],
        transactions: [transaction],
        events: { ...noEvents(), configured: [configured] },
      });
      return { safe, request };
    }

    function queuedCallTo(to: string, data: Hex): MultisigTransaction {
      return multisigTransactionBuilder()
        .with('to', getAddress(to))
        .with('data', data)
        .with('operation', Operation.CALL)
        .with('nonce', safeNonce)
        .with('isExecuted', false)
        .with('safeTxHash', hash())
        .build();
    }

    it('should link a queued applyConfiguration of the root', async () => {
      const { safe, request } = arrangeExecutedRequest();
      const apply = queuedCallTo(
        GUARD,
        applyConfigurationEncoder()
          .with('configurations', request.configurations)
          .encode(),
      );
      withQueue([apply]);

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.transactions.apply).toEqual([
        expect.objectContaining({
          safeTxHash: apply.safeTxHash,
          canRunNow: true,
        }),
      ]);
    });

    it('should link a queued invalidateRoot of the root', async () => {
      const { safe, request } = arrangeExecutedRequest();
      const cancel = queuedCallTo(
        GUARD,
        invalidateRootEncoder().with('configureRoot', request.root).encode(),
      );
      withQueue([cancel]);

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.transactions.cancel).toEqual([
        expect.objectContaining({ safeTxHash: cancel.safeTxHash }),
      ]);
    });

    it('should ignore a call to a contract that is not a known guard', async () => {
      const { safe, request } = arrangeExecutedRequest();
      withQueue([
        queuedCallTo(
          faker.finance.ethereumAddress(),
          invalidateRootEncoder().with('configureRoot', request.root).encode(),
        ),
      ]);

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.transactions.cancel).toEqual([]);
    });

    it('should ignore a call to a guard that does not decode', async () => {
      const { safe } = arrangeExecutedRequest();
      withQueue([queuedCallTo(GUARD, hash())]);

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.transactions).toMatchObject({ apply: [], cancel: [] });
      expect(item.status).toBe(ConfigurationRequestStatus.Ready);
      expect(loggingService.debug).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Could not decode a call to a SafePolicyGuard',
          chainId: safe.chainId,
        }),
      );
    });

    it('should link a call to a guard known only from its root events', async () => {
      const safe = safeRef();
      const guard = getAddress(faker.finance.ethereumAddress());
      const request = storedRequest(safe);
      const transaction = transactionOf(safe, request.safeTxHash, {
        nonce: safeNonce - 1,
        isExecuted: true,
        isSuccessful: true,
        blockNumber: faker.number.int({ min: 1, max: 1_000_000 }),
        transactionHash: hash(),
      });
      const configured = policyIndexerRootConfiguredBuilder()
        .with('chainId', safe.chainId)
        .with('safe', safe.address)
        .with('guard', guard)
        .with('root', request.root)
        .with('blockNumber', transaction.blockNumber as number)
        .with('transactionHash', transaction.transactionHash as Hex)
        .with('readyAt', now - 1)
        .build();
      const root = policyIndexerConfigurationRootBuilder()
        .with('chainId', safe.chainId)
        .with('safe', safe.address)
        .with('guard', guard)
        .build();
      const cancel = queuedCallTo(
        guard,
        invalidateRootEncoder().with('configureRoot', request.root).encode(),
      );
      arrange({
        requests: [request],
        transactions: [transaction],
        queue: [cancel],
        events: { ...noEvents(), roots: [root], configured: [configured] },
      });

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.transactions.cancel).toEqual([
        expect.objectContaining({ safeTxHash: cancel.safeTxHash }),
      ]);
    });

    it('should link a queued apply to the executed request, not a queued one, while the indexer is down', async () => {
      const safe = safeRef();
      const configurations = [policyConfigurationBuilder().build()];
      const root = configurationRoot(configurations);
      const [executed, queued] = [storedRequest(safe), storedRequest(safe)].map(
        (request) => ({ ...request, configurations, root }),
      );
      const apply = queuedCallTo(
        GUARD,
        applyConfigurationEncoder()
          .with('configurations', configurations)
          .encode(),
      );
      arrange({
        requests: [executed, queued],
        transactions: [
          transactionOf(safe, executed.safeTxHash, {
            nonce: safeNonce - 1,
            isExecuted: true,
            isSuccessful: true,
            blockNumber: faker.number.int({ min: 1, max: 1_000_000 }),
            transactionHash: hash(),
          }),
          transactionOf(safe, queued.safeTxHash),
        ],
        queue: [apply],
      });
      policyIndexerRepository.getRootEvents.mockRejectedValue(
        new Error('Indexer down'),
      );

      const [executedItem, queuedItem] = await reader.read({
        spaceId,
        safes: [safe],
        now,
      });

      expect(executedItem.status).toBe(ConfigurationRequestStatus.Processing);
      expect(executedItem.transactions.apply).toEqual([
        expect.objectContaining({ safeTxHash: apply.safeTxHash }),
      ]);
      expect(queuedItem.status).toBe(ConfigurationRequestStatus.Queued);
      expect(queuedItem.transactions.apply).toEqual([]);
    });
  });

  describe('executed calls of a root the indexer has not reached', () => {
    function arrangeIndexedRequest(): {
      safe: SafeRef;
      request: StoredConfigurationRequest;
      progressBlock: number;
    } {
      const safe = safeRef();
      const request = storedRequest(safe);
      const blockNumber = faker.number.int({ min: 1, max: 1_000_000 });
      const transaction = transactionOf(safe, request.safeTxHash, {
        nonce: safeNonce - 2,
        isExecuted: true,
        isSuccessful: true,
        blockNumber,
        transactionHash: hash(),
      });
      const configured = policyIndexerRootConfiguredBuilder()
        .with('chainId', safe.chainId)
        .with('safe', safe.address)
        .with('guard', GUARD)
        .with('root', request.root)
        .with('blockNumber', blockNumber)
        .with('transactionHash', transaction.transactionHash as Hex)
        .with('readyAt', now - 1)
        .build();
      const progressBlock = blockNumber + 5;
      arrange({
        requests: [request],
        transactions: [transaction],
        events: {
          ...noEvents(),
          meta: [
            {
              chainId: safe.chainId,
              progressBlock,
              sourceBlock: progressBlock + 10,
              isReady: true,
            },
          ],
          configured: [configured],
        },
      });
      return { safe, request, progressBlock };
    }

    it('should keep the request processing, with the apply linked, until the indexer reaches it', async () => {
      const { safe, request, progressBlock } = arrangeIndexedRequest();
      const apply = transactionOf(safe, hash(), {
        to: GUARD,
        data: applyConfigurationEncoder()
          .with('configurations', request.configurations)
          .encode(),
        operation: Operation.CALL,
        nonce: safeNonce - 1,
        isExecuted: true,
        isSuccessful: true,
        blockNumber: progressBlock + 5,
        transactionHash: hash(),
      });
      withExecuted([apply]);

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.status).toBe(ConfigurationRequestStatus.Processing);
      expect(item.transactions.apply).toEqual([
        expect.objectContaining({
          safeTxHash: apply.safeTxHash,
          isExecuted: true,
        }),
      ]);
      expect(safeRepository.getMultisigTransactions).toHaveBeenCalledWith({
        chainId: safe.chainId,
        safeAddress: safe.address,
        limit: 20,
      });
    });

    it('should leave the Safe out when its executed transactions cannot be read', async () => {
      const { safe } = arrangeIndexedRequest();
      safeRepository.getMultisigTransactions.mockRejectedValue(
        new Error('Transaction Service down'),
      );

      await expect(
        reader.read({ spaceId, safes: [safe], now }),
      ).resolves.toEqual([]);
      expect(loggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Could not read the configuration requests of a Safe',
          chainId: safe.chainId,
          safeAddress: safe.address,
          error: 'Transaction Service down',
        }),
      );
    });

    it('should not read the executed transactions of a Safe the indexer holds no request of', async () => {
      const safe = safeRef();
      const request = storedRequest(safe);
      arrange({
        requests: [request],
        transactions: [transactionOf(safe, request.safeTxHash)],
      });

      await reader.read({ spaceId, safes: [safe], now });

      expect(safeRepository.getMultisigTransactions).not.toHaveBeenCalled();
    });
  });

  describe('guard removal', () => {
    function setGuardOf(guard: Address): Hex {
      return encodeFunctionData({
        abi: SafeGuardManagerAbi,
        functionName: 'setGuard',
        args: [guard],
      });
    }

    /** An applied removal of the guard on a Safe holding {@link slots}. */
    function arrangeAppliedRemoval(
      slots: { guard: Address; moduleGuard: Address | null } = {
        guard: GUARD,
        moduleGuard: null,
      },
    ): { safe: SafeRef; appliedAt: number } {
      const safe = safeRef();
      const request = removalRequest(safe);
      const blockNumber = faker.number.int({ min: 1, max: 1_000_000 });
      const appliedAt = now - 10;
      const transaction = transactionOf(safe, request.safeTxHash, {
        nonce: safeNonce - 2,
        isExecuted: true,
        isSuccessful: true,
        blockNumber,
        transactionHash: hash(),
      });
      arrange({
        requests: [request],
        transactions: [transaction],
        events: {
          ...noEvents(),
          meta: [
            {
              chainId: safe.chainId,
              progressBlock: blockNumber + 10,
              sourceBlock: blockNumber + 10,
              isReady: true,
            },
          ],
          configured: [
            policyIndexerRootConfiguredBuilder()
              .with('chainId', safe.chainId)
              .with('safe', safe.address)
              .with('guard', GUARD)
              .with('root', request.root)
              .with('blockNumber', blockNumber)
              .with('transactionHash', transaction.transactionHash as Hex)
              .with('readyAt', appliedAt - 1)
              .build(),
          ],
          applied: [
            policyIndexerRootEventBuilder()
              .with('chainId', safe.chainId)
              .with('safe', safe.address)
              .with('guard', GUARD)
              .with('root', request.root)
              .with('blockNumber', blockNumber + 1)
              .with('executedAt', appliedAt)
              .build(),
          ],
        },
      });
      safeRepository.getSafe.mockResolvedValue(
        safeBuilder()
          .with('address', safe.address)
          .with('nonce', safeNonce)
          .with('guard', slots.guard)
          .with('moduleGuard', slots.moduleGuard)
          .build(),
      );
      return { safe, appliedAt };
    }

    it('should link a queued setGuard(0) on the Safe as the guard removal', async () => {
      const { safe } = arrangeAppliedRemoval();
      const removal = transactionOf(safe, hash(), {
        to: safe.address,
        data: setGuardOf(zeroAddress),
        operation: Operation.CALL,
      });
      withQueue([removal]);

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.kind).toBe('removal');
      expect(item.status).toBe(ConfigurationRequestStatus.GuardRemovalPending);
      expect(item.transactions.guardRemoval).toEqual([
        expect.objectContaining({ safeTxHash: removal.safeTxHash }),
      ]);
    });

    it('should not take a setGuard to another guard, or on another contract, as the guard removal', async () => {
      const { safe } = arrangeAppliedRemoval();
      withQueue([
        transactionOf(safe, hash(), {
          to: safe.address,
          data: setGuardOf(getAddress(faker.finance.ethereumAddress())),
          operation: Operation.CALL,
        }),
        transactionOf(safe, hash(), {
          to: getAddress(faker.finance.ethereumAddress()),
          data: setGuardOf(zeroAddress),
          operation: Operation.CALL,
          nonce: safeNonce + 1,
        }),
      ]);

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.status).toBe(ConfigurationRequestStatus.GuardRemoval);
      expect(item.transactions.guardRemoval).toEqual([]);
    });

    it('should report the removal as removed once a setGuard(0) executed', async () => {
      const { safe, appliedAt } = arrangeAppliedRemoval();
      withExecuted([
        transactionOf(safe, hash(), {
          to: safe.address,
          data: setGuardOf(zeroAddress),
          operation: Operation.CALL,
          nonce: safeNonce - 1,
          isExecuted: true,
          isSuccessful: true,
          transactionHash: hash(),
          executionDate: new Date((appliedAt + 5) * 1_000),
        }),
      ]);

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.status).toBe(ConfigurationRequestStatus.Removed);
    });

    it('should report the removal as removed when the Safe holds no guard', async () => {
      const { safe } = arrangeAppliedRemoval({
        guard: zeroAddress,
        moduleGuard: null,
      });

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.status).toBe(ConfigurationRequestStatus.Removed);
    });
  });

  describe('setups', () => {
    function executedSetup(
      safe: SafeRef,
      request: StoredConfigurationRequest,
      overrides: Partial<MultisigTransaction> = {},
    ): MultisigTransaction {
      return transactionOf(safe, request.safeTxHash, {
        to: GUARD,
        data: configureImmediatelyEncoder()
          .with('configurations', request.configurations)
          .encode(),
        operation: Operation.CALL,
        nonce: safeNonce - 1,
        isExecuted: true,
        isSuccessful: true,
        blockNumber: 1_000,
        transactionHash: hash(),
        executionDate: new Date(now * 1_000),
        ...overrides,
      });
    }

    function indexedTo(safe: SafeRef, block: number): PolicyIndexerRootEvents {
      return {
        ...noEvents(),
        meta: [
          {
            chainId: safe.chainId,
            progressBlock: block,
            sourceBlock: block,
            isReady: true,
          },
        ],
      };
    }

    it('should report an indexed setup as applied on its guard', async () => {
      const safe = safeRef();
      const request = storedRequest(safe);
      arrange({
        requests: [request],
        transactions: [executedSetup(safe, request)],
        events: indexedTo(safe, 1_000),
      });

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item).toEqual(
        expect.objectContaining({
          kind: 'setup',
          status: ConfigurationRequestStatus.Applied,
          guard: GUARD,
        }),
      );
    });

    it('should report a setup the indexer has not reached as processing', async () => {
      const safe = safeRef();
      const request = storedRequest(safe);
      arrange({
        requests: [request],
        transactions: [executedSetup(safe, request)],
        events: indexedTo(safe, 999),
      });

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item.status).toBe(ConfigurationRequestStatus.Processing);
    });

    it('should not take configureImmediately of other configurations as the setup', async () => {
      const safe = safeRef();
      const request = storedRequest(safe);
      arrange({
        requests: [request],
        transactions: [
          executedSetup(safe, request, {
            data: configureImmediatelyEncoder().encode(),
          }),
        ],
        events: indexedTo(safe, 1_000),
      });

      const [item] = await reader.read({ spaceId, safes: [safe], now });

      expect(item).toMatchObject({
        kind: 'request',
        guard: null,
        status: ConfigurationRequestStatus.Processing,
      });
    });

    it('should not count an executed setup as active without the indexer', async () => {
      const safe = safeRef();
      const [setup, queued] = [storedRequest(safe), storedRequest(safe)];
      arrange({
        requests: [setup, queued],
        transactions: [
          executedSetup(safe, setup),
          transactionOf(safe, queued.safeTxHash),
        ],
      });
      policyIndexerRepository.getRootEvents.mockRejectedValue(
        new DataSourceError('Unavailable', HttpStatus.SERVICE_UNAVAILABLE),
      );

      await expect(reader.countActive({ spaceId, safe, now })).resolves.toBe(1);
      expect(safePolicyGuardRepository.getWindow).not.toHaveBeenCalled();
    });
  });

  describe('countActive', () => {
    function executedRequest(
      safe: SafeRef,
      request: StoredConfigurationRequest,
      executedAt: number,
      overrides: Partial<MultisigTransaction> = {},
    ): MultisigTransaction {
      return transactionOf(safe, request.safeTxHash, {
        to: GUARD,
        data: requestConfigurationEncoder()
          .with('configureRoot', request.root)
          .encode(),
        operation: Operation.CALL,
        nonce: safeNonce - 1,
        isExecuted: true,
        isSuccessful: true,
        blockNumber: faker.number.int({ min: 1, max: 1_000_000 }),
        transactionHash: hash(),
        executionDate: new Date(executedAt * 1_000),
        ...overrides,
      });
    }

    function configuredBy(
      safe: SafeRef,
      request: StoredConfigurationRequest,
      transaction: MultisigTransaction,
      readyAt: number,
    ): PolicyIndexerRootConfigured {
      return policyIndexerRootConfiguredBuilder()
        .with('chainId', safe.chainId)
        .with('safe', safe.address)
        .with('guard', GUARD)
        .with('root', request.root)
        .with('blockNumber', transaction.blockNumber as number)
        .with('transactionHash', transaction.transactionHash as Hex)
        .with('readyAt', readyAt)
        .build();
    }

    it('should count nothing, reading nothing upstream, when no request is stored', async () => {
      configurationRequestsRepository.findTransactionsBySafes.mockResolvedValue(
        [],
      );

      await expect(
        reader.countActive({ spaceId, safe: safeRef(), now }),
      ).resolves.toBe(0);
      expect(policyIndexerRepository.getRootEvents).not.toHaveBeenCalled();
    });

    it('should count the queued, processing, delayed and ready requests', async () => {
      const safe = safeRef();
      const [queued, replaced, processing, delayed, ready, applied] =
        Array.from({ length: 6 }, () => storedRequest(safe));
      const processingTx = executedRequest(safe, processing, now);
      const delayedTx = executedRequest(safe, delayed, now);
      const readyTx = executedRequest(safe, ready, now);
      const appliedTx = executedRequest(safe, applied, now);
      arrange({
        requests: [queued, replaced, processing, delayed, ready, applied],
        transactions: [
          transactionOf(safe, queued.safeTxHash),
          transactionOf(safe, replaced.safeTxHash, { nonce: safeNonce - 1 }),
          processingTx,
          delayedTx,
          readyTx,
          appliedTx,
        ],
        events: {
          ...noEvents(),
          meta: [
            {
              chainId: safe.chainId,
              progressBlock: 1_000_001,
              sourceBlock: 1_000_001,
              isReady: true,
            },
          ],
          configured: [
            configuredBy(safe, delayed, delayedTx, now + 60),
            configuredBy(safe, ready, readyTx, now - 1),
            configuredBy(safe, applied, appliedTx, now - 1),
          ],
          applied: [
            {
              ...configuredBy(safe, applied, appliedTx, now - 1),
              blockNumber: (appliedTx.blockNumber as number) + 1,
            },
          ],
        },
      });
      // Not indexed yet: its block is past the indexer's progress.
      processingTx.blockNumber = 1_000_002;
      safeRepository.getMultisigTransactions.mockResolvedValue(
        pageBuilder<MultisigTransaction>()
          .with('results', [])
          .with('next', null)
          .build(),
      );

      await expect(reader.countActive({ spaceId, safe, now })).resolves.toBe(4);
      expect(safePolicyGuardRepository.getWindow).not.toHaveBeenCalled();
    });

    describe('when the indexer cannot be read', () => {
      let safe: SafeRef;
      let window: { delay: number; expiry: number };

      beforeEach(() => {
        safe = safeRef();
        window = {
          delay: faker.number.int({ min: 60, max: 86_400 }),
          expiry: faker.number.int({ min: 60, max: 604_800 }),
        };
        safePolicyGuardRepository.getWindow.mockResolvedValue(window);
      });

      function arrangeWithoutIndexer(args: {
        requests: Array<StoredConfigurationRequest>;
        transactions: Array<MultisigTransaction>;
      }): void {
        arrange(args);
        policyIndexerRepository.getRootEvents.mockRejectedValue(
          new DataSourceError('Unavailable', HttpStatus.SERVICE_UNAVAILABLE),
        );
      }

      it('should count queued requests, and not replaced, reverted or gone ones', async () => {
        const [queued, later, replaced, reverted, gone] = Array.from(
          { length: 5 },
          () => storedRequest(safe),
        );
        arrangeWithoutIndexer({
          requests: [queued, later, replaced, reverted, gone],
          transactions: [
            transactionOf(safe, queued.safeTxHash),
            transactionOf(safe, later.safeTxHash, { nonce: safeNonce + 1 }),
            transactionOf(safe, replaced.safeTxHash, { nonce: safeNonce - 1 }),
            executedRequest(safe, reverted, now, { isSuccessful: false }),
          ],
        });

        await expect(reader.countActive({ spaceId, safe, now })).resolves.toBe(
          2,
        );
        expect(loggingService.warn).toHaveBeenCalledWith(
          expect.objectContaining({
            message:
              'Could not read the root events of a Safe, counting its active configuration requests from its transactions',
          }),
        );
      });

      it("should count an executed request until its guard's delay and expiry have passed", async () => {
        const [open, closed] = [storedRequest(safe), storedRequest(safe)];
        const span = window.delay + window.expiry;
        arrangeWithoutIndexer({
          requests: [open, closed],
          transactions: [
            executedRequest(safe, open, now - span + 1),
            executedRequest(safe, closed, now - span),
          ],
        });

        await expect(reader.countActive({ spaceId, safe, now })).resolves.toBe(
          1,
        );
        expect(safePolicyGuardRepository.getWindow).toHaveBeenCalledWith({
          chainId: safe.chainId,
          guard: GUARD,
        });
      });

      it('should count an executed request whose guard window cannot be read', async () => {
        const request = storedRequest(safe);
        arrangeWithoutIndexer({
          requests: [request],
          transactions: [executedRequest(safe, request, now - 10 ** 9)],
        });
        safePolicyGuardRepository.getWindow.mockRejectedValue(
          new Error('RPC unavailable'),
        );

        await expect(reader.countActive({ spaceId, safe, now })).resolves.toBe(
          1,
        );
      });

      it('should count an executed request that requests its root on no known guard', async () => {
        const request = storedRequest(safe);
        arrangeWithoutIndexer({
          requests: [request],
          transactions: [
            executedRequest(safe, request, now - 10 ** 9, {
              to: getAddress(faker.finance.ethereumAddress()),
            }),
          ],
        });

        await expect(reader.countActive({ spaceId, safe, now })).resolves.toBe(
          1,
        );
        expect(safePolicyGuardRepository.getWindow).not.toHaveBeenCalled();
      });

      describe('an executed removal', () => {
        function arrangeRemoval(slots: {
          guard: Address;
          moduleGuard: Address | null;
        }): void {
          const request = removalRequest(safe);
          arrangeWithoutIndexer({
            requests: [request],
            transactions: [executedRequest(safe, request, now - 10 ** 9)],
          });
          safeRepository.getSafe.mockResolvedValue(
            safeBuilder()
              .with('address', safe.address)
              .with('nonce', safeNonce)
              .with('guard', slots.guard)
              .with('moduleGuard', slots.moduleGuard)
              .build(),
          );
        }

        it('should count it, past its window, while its guard is the guard', async () => {
          arrangeRemoval({ guard: GUARD, moduleGuard: null });

          await expect(
            reader.countActive({ spaceId, safe, now }),
          ).resolves.toBe(1);
          expect(safePolicyGuardRepository.getWindow).not.toHaveBeenCalled();
        });

        it('should count it while its guard is only the module guard', async () => {
          arrangeRemoval({ guard: zeroAddress, moduleGuard: GUARD });

          await expect(
            reader.countActive({ spaceId, safe, now }),
          ).resolves.toBe(1);
        });

        it('should not count it once its guard is off the Safe', async () => {
          arrangeRemoval({
            guard: getAddress(faker.finance.ethereumAddress()),
            moduleGuard: null,
          });

          await expect(
            reader.countActive({ spaceId, safe, now }),
          ).resolves.toBe(0);
        });
      });

      it('should fail when a Safe transaction cannot be read', async () => {
        const request = storedRequest(safe);
        arrangeWithoutIndexer({ requests: [request], transactions: [] });
        const error = new DataSourceError(
          'Unavailable',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
        safeRepository.getMultiSigTransaction.mockRejectedValue(error);

        await expect(reader.countActive({ spaceId, safe, now })).rejects.toBe(
          error,
        );
      });
    });
  });
});
