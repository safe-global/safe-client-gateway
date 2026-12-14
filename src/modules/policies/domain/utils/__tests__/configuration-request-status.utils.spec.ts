// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { type Address, getAddress, type Hex, toFunctionSelector } from 'viem';
import { storedConfigurationRequestBuilder } from '#/modules/policies/domain/entities/__tests__/stored-configuration-request.builder';
import { ConfigurationRequestStatus } from '#/modules/policies/domain/entities/configuration-request.entity';
import {
  policyIndexerConfigurationRootBuilder,
  policyIndexerRootConfiguredBuilder,
  policyIndexerRootEventBuilder,
} from '#/modules/policies/domain/entities/indexer/__tests__/configuration-root.builder';
import type {
  PolicyIndexerRootConfigured,
  PolicyIndexerRootEvent,
  PolicyIndexerRootEvents,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { StoredConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
import { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import {
  getPolicyContracts,
  getPolicyTypeOfContract,
  POLICY_ENGINE_CHAIN_IDS,
} from '#/modules/policies/domain/policy-deployments.constants';
import {
  type RootCall,
  resolveConfigurationRequests,
} from '#/modules/policies/domain/utils/configuration-request-status.utils';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { confirmationBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction-confirmation.builder';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';

function hash(): Hex {
  return faker.string.hexadecimal({ length: 64, casing: 'lower' }) as Hex;
}

describe('resolveConfigurationRequests', () => {
  const now = Math.floor(Date.now() / 1_000);
  const indexingGracePeriodMs = 60_000;
  let safe: SafeRef;
  let guard: Address;
  let safeNonce: number;
  let expiry: number;
  let block: number;

  beforeEach(() => {
    safe = {
      chainId: faker.string.numeric({ length: { min: 1, max: 6 } }),
      address: getAddress(faker.finance.ethereumAddress()),
    };
    guard = getAddress(faker.finance.ethereumAddress());
    safeNonce = faker.number.int({ min: 10, max: 1_000 });
    expiry = faker.number.int({ min: 60, max: 100_000 });
    block = faker.number.int({ min: 1_000, max: 100_000_000 });
  });

  function storedRequest(root?: Hex): StoredConfigurationRequest {
    const request = storedConfigurationRequestBuilder()
      .with('chainId', safe.chainId)
      .with('safeAddress', safe.address)
      .build();
    return root ? { ...request, root } : request;
  }

  function queuedTransaction(
    request: StoredConfigurationRequest,
    nonce = safeNonce,
  ): MultisigTransaction {
    return multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('safeTxHash', request.safeTxHash)
      .with('nonce', nonce)
      .with('isExecuted', false)
      .with('isSuccessful', null)
      .with('blockNumber', null)
      .with('transactionHash', null)
      .with('executionDate', null)
      .build();
  }

  function executedTransaction(
    request: StoredConfigurationRequest,
    blockNumber = block,
  ): MultisigTransaction {
    return multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('safeTxHash', request.safeTxHash)
      .with('nonce', safeNonce - 1)
      .with('isExecuted', true)
      .with('isSuccessful', true)
      .with('blockNumber', blockNumber)
      .with('transactionHash', hash())
      .build();
  }

  /** The `RootConfigured` {@link transaction} emitted. */
  function configuredBy(
    transaction: MultisigTransaction,
    root: Hex,
    readyAt: number,
    logIndex = 0,
  ): PolicyIndexerRootConfigured {
    return policyIndexerRootConfiguredBuilder()
      .with('chainId', safe.chainId)
      .with('safe', safe.address)
      .with('guard', guard)
      .with('root', root)
      .with('blockNumber', transaction.blockNumber ?? block)
      .with('logIndex', logIndex)
      .with('transactionHash', transaction.transactionHash as Hex)
      .with('readyAt', readyAt)
      .build();
  }

  function closingEvent(
    root: Hex,
    blockNumber: number,
    executedAt: number,
    logIndex = 0,
  ): PolicyIndexerRootEvent {
    return policyIndexerRootEventBuilder()
      .with('chainId', safe.chainId)
      .with('safe', safe.address)
      .with('guard', guard)
      .with('root', root)
      .with('blockNumber', blockNumber)
      .with('logIndex', logIndex)
      .with('executedAt', executedAt)
      .build();
  }

  function events(
    overrides: Partial<PolicyIndexerRootEvents> & { progressBlock?: number },
  ): PolicyIndexerRootEvents {
    const readyAt = now;
    return {
      meta: [
        {
          chainId: safe.chainId,
          progressBlock: overrides.progressBlock ?? block + 1_000,
          sourceBlock: block + 1_000,
          isReady: true,
        },
      ],
      roots: [
        policyIndexerConfigurationRootBuilder()
          .with('chainId', safe.chainId)
          .with('safe', safe.address)
          .with('guard', guard)
          .with('readyAt', readyAt)
          .with('expiresAt', readyAt + expiry)
          .build(),
      ],
      configured: overrides.configured ?? [],
      applied: overrides.applied ?? [],
      invalidated: overrides.invalidated ?? [],
      ...(overrides.meta ? { meta: overrides.meta } : {}),
    };
  }

  function resolve(args: {
    requests: Array<StoredConfigurationRequest>;
    transactions: Array<MultisigTransaction>;
    events?: PolicyIndexerRootEvents;
    rejectedNonces?: Array<number>;
    queuedCalls?: Array<RootCall>;
    executedCalls?: Array<RootCall>;
    setups?: Array<StoredConfigurationRequest>;
    guardSlots?: { guard: Address | null; moduleGuard: Address | null };
    guardRemovals?: Array<MultisigTransaction>;
  }): ReturnType<typeof resolveConfigurationRequests> {
    return resolveConfigurationRequests({
      safe,
      safeNonce,
      requests: args.requests,
      transactions: new Map(args.transactions.map((tx) => [tx.safeTxHash, tx])),
      setups: new Map(
        (args.setups ?? []).map((request) => [request.safeTxHash, guard]),
      ),
      rejectedNonces: new Set(args.rejectedNonces ?? []),
      events: args.events ?? events({}),
      queuedCalls: args.queuedCalls ?? [],
      executedCalls: args.executedCalls ?? [],
      guardSlots: args.guardSlots ?? { guard, moduleGuard: null },
      guardRemovals: args.guardRemovals ?? [],
      indexingGracePeriodMs,
      now,
    });
  }

  describe('before execution', () => {
    it('should report a transaction at the next nonce as queued and runnable', () => {
      const request = storedRequest();
      const transaction = queuedTransaction(request);

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
      });

      expect(item).toEqual({
        safe,
        safeTxHash: request.safeTxHash,
        kind: 'request',
        guard: null,
        root: request.root,
        configurations: request.configurations,
        status: ConfigurationRequestStatus.Queued,
        requestedAt: null,
        readyAt: null,
        expiresAt: null,
        createdAt: Math.floor(request.createdAt.getTime() / 1_000),
        transactions: {
          request: {
            safeTxHash: transaction.safeTxHash,
            transactionHash: null,
            nonce: safeNonce,
            confirmations: transaction.confirmations?.length ?? 0,
            confirmationsRequired: transaction.confirmationsRequired,
            isExecuted: false,
            canRunNow: true,
            executedAt: null,
          },
          apply: [],
          cancel: [],
          guardRemoval: [],
        },
      });
    });

    it('should report a transaction past the next nonce as queued, not runnable', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [
          queuedTransaction(
            request,
            safeNonce + faker.number.int({ min: 1, max: 5 }),
          ),
        ],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Queued);
      expect(item.transactions.request.canRunNow).toBe(false);
    });

    it('should report a transaction whose nonce another transaction used as replaced', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [queuedTransaction(request, safeNonce - 1)],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Replaced);
    });

    it('should report a transaction whose nonce a rejection used as rejected', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [queuedTransaction(request, safeNonce - 1)],
        rejectedNonces: [safeNonce - 1],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Rejected);
    });

    it('should report a confirmed transaction the Safe just moved past as processing', () => {
      const request = storedRequest();
      const confirmationsRequired = faker.number.int({ min: 1, max: 3 });
      const transaction = multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('safeTxHash', request.safeTxHash)
        .with('nonce', safeNonce - 1)
        .with('isExecuted', false)
        .with('confirmationsRequired', confirmationsRequired)
        .with(
          'confirmations',
          Array.from({ length: confirmationsRequired }, () =>
            confirmationBuilder().build(),
          ),
        )
        .with('modified', new Date(now * 1_000 - indexingGracePeriodMs / 2))
        .build();

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Processing);
    });

    it('should report a confirmed transaction the Safe moved past after the grace period as replaced', () => {
      const request = storedRequest();
      const transaction = multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('safeTxHash', request.safeTxHash)
        .with('nonce', safeNonce - 1)
        .with('isExecuted', false)
        .with('confirmationsRequired', 1)
        .with('confirmations', [confirmationBuilder().build()])
        .with('modified', new Date(now * 1_000 - indexingGracePeriodMs * 2))
        .build();

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Replaced);
    });

    it('should leave out a request whose transaction is gone', () => {
      const request = storedRequest();

      expect(resolve({ requests: [request], transactions: [] })).toEqual([]);
    });
  });

  describe('after execution', () => {
    it('should report a transaction the indexer has not reached as processing', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [executedTransaction(request)],
        events: events({ progressBlock: block - 1 }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Processing);
    });

    it('should report a transaction as processing when the chain has no indexer progress', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [executedTransaction(request)],
        events: events({ meta: [] }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Processing);
    });

    it('should report an executed transaction without a block number as processing', () => {
      const request = storedRequest();
      const transaction = {
        ...executedTransaction(request),
        blockNumber: null,
      };

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Processing);
    });

    it('should report no expiry when the guard has no root row', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: {
          ...events({
            configured: [configuredBy(transaction, request.root, now - 1)],
          }),
          roots: [],
        },
      });

      expect(item).toMatchObject({
        guard,
        readyAt: now - 1,
        expiresAt: null,
        status: ConfigurationRequestStatus.Ready,
      });
    });

    it('should not take the RootConfigured of another transaction', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);
      const other = executedTransaction(storedRequest());

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        // The root was requested, but by another transaction.
        events: events({
          configured: [configuredBy(other, request.root, now)],
        }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Processing);
      expect(item.guard).toBeNull();
    });

    it('should match the transaction hash whatever its case', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);
      const readyAt = now + 1;

      const [item] = resolve({
        requests: [request],
        transactions: [
          {
            ...transaction,
            transactionHash: transaction.transactionHash?.toUpperCase() as Hex,
          },
        ],
        events: events({
          configured: [configuredBy(transaction, request.root, readyAt)],
        }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Delay);
    });

    it('should report a root before readyAt as delay, with its timing from the event', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);
      const readyAt = now + faker.number.int({ min: 1, max: 1_000 });
      const configured = configuredBy(transaction, request.root, readyAt);

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({ configured: [configured] }),
      });

      expect(item).toMatchObject({
        status: ConfigurationRequestStatus.Delay,
        guard,
        requestedAt: configured.executedAt,
        readyAt,
        expiresAt: readyAt + expiry,
      });
      expect(item.transactions.request).toMatchObject({
        isExecuted: true,
        canRunNow: false,
        transactionHash: transaction.transactionHash,
      });
    });

    it('should report a root from readyAt until expiresAt as ready', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({
          configured: [configuredBy(transaction, request.root, now)],
        }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Ready);
    });

    it('should report a root past expiresAt as expired', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({
          configured: [configuredBy(transaction, request.root, now - expiry)],
        }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Expired);
    });

    it('should report an applied root as applied, linking the apply', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);
      const applied = closingEvent(request.root, block + 1, now);

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({
          configured: [configuredBy(transaction, request.root, now - 1)],
          applied: [applied],
        }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Applied);
      expect(item.transactions.apply).toEqual([
        {
          safeTxHash: null,
          transactionHash: applied.transactionHash,
          nonce: null,
          confirmations: null,
          confirmationsRequired: null,
          isExecuted: true,
          canRunNow: false,
          executedAt: applied.executedAt,
        },
      ]);
    });

    it('should report a root invalidated before it expired as cancelled', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);
      const readyAt = now - 1;

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({
          configured: [configuredBy(transaction, request.root, readyAt)],
          invalidated: [closingEvent(request.root, block + 1, readyAt)],
        }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Cancelled);
      expect(item.transactions.cancel).toHaveLength(1);
    });

    it('should report a root invalidated after it expired as expired', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);
      const readyAt = now - expiry - 1;

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({
          configured: [configuredBy(transaction, request.root, readyAt)],
          invalidated: [
            closingEvent(request.root, block + 1, readyAt + expiry),
          ],
        }),
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Expired);
    });

    it.each([
      ['apply', ConfigurationRequestStatus.Applied],
      ['cancel', ConfigurationRequestStatus.Cancelled],
    ] as const)(
      'should let the first closing event win, here an %s',
      (first, status) => {
        const request = storedRequest();
        const transaction = executedTransaction(request);
        const apply = closingEvent(
          request.root,
          block + 1,
          now,
          first === 'apply' ? 0 : 1,
        );
        const cancel = closingEvent(
          request.root,
          block + 1,
          now,
          first === 'apply' ? 1 : 0,
        );

        const [item] = resolve({
          requests: [request],
          transactions: [transaction],
          events: events({
            configured: [configuredBy(transaction, request.root, now - 1)],
            applied: [apply],
            invalidated: [cancel],
          }),
        });

        expect(item.status).toBe(status);
      },
    );

    it('should close a request when the same root is requested again, and give the later events to the later request', () => {
      const root = storedRequest().root;
      const first = storedRequest(root);
      const second = storedRequest(root);
      const firstTransaction = executedTransaction(first, block);
      const secondTransaction = executedTransaction(second, block + 10);
      const applied = closingEvent(root, block + 20, now);

      const [firstItem, secondItem] = resolve({
        requests: [first, second],
        transactions: [firstTransaction, secondTransaction],
        events: events({
          configured: [
            configuredBy(firstTransaction, root, now - 1),
            configuredBy(secondTransaction, root, now - 1),
          ],
          applied: [applied],
        }),
      });

      expect(firstItem.status).toBe(ConfigurationRequestStatus.Cancelled);
      expect(firstItem.transactions.apply).toEqual([]);
      expect(secondItem.status).toBe(ConfigurationRequestStatus.Applied);
      expect(secondItem.transactions.apply).toHaveLength(1);
    });

    it('should order events in one block by log index', () => {
      const root = storedRequest().root;
      const first = storedRequest(root);
      const second = storedRequest(root);
      const firstTransaction = executedTransaction(first, block);
      const secondTransaction = executedTransaction(second, block);

      const [firstItem, secondItem] = resolve({
        requests: [first, second],
        transactions: [firstTransaction, secondTransaction],
        events: events({
          configured: [
            configuredBy(secondTransaction, root, now - 1, 5),
            configuredBy(firstTransaction, root, now - 1, 1),
          ],
          // Between the two requests: the first one's.
          invalidated: [closingEvent(root, block, now - 1, 3)],
        }),
      });

      expect(firstItem.status).toBe(ConfigurationRequestStatus.Cancelled);
      expect(firstItem.transactions.cancel).toHaveLength(1);
      expect(secondItem.status).toBe(ConfigurationRequestStatus.Ready);
      expect(secondItem.transactions.cancel).toEqual([]);
    });

    it('should resolve the same statuses whatever order the events come in', () => {
      const root = storedRequest().root;
      const requests = [
        storedRequest(root),
        storedRequest(root),
        storedRequest(root),
      ];
      const transactions = requests.map((request, index) =>
        executedTransaction(request, block + index * 10),
      );
      const rootEvents = events({
        configured: transactions.map((tx) => configuredBy(tx, root, now - 1)),
        applied: [closingEvent(root, block + 25, now)],
        invalidated: [closingEvent(root, block + 5, now - 1)],
      });
      const expected = resolve({ requests, transactions, events: rootEvents });

      const shuffled = resolve({
        requests,
        transactions,
        events: {
          ...rootEvents,
          configured: faker.helpers.shuffle(rootEvents.configured),
          applied: faker.helpers.shuffle(rootEvents.applied),
          invalidated: faker.helpers.shuffle(rootEvents.invalidated),
        },
      });

      expect(shuffled).toEqual(expected);
      expect(expected.map((item) => item.status)).toEqual([
        ConfigurationRequestStatus.Cancelled,
        ConfigurationRequestStatus.Cancelled,
        ConfigurationRequestStatus.Applied,
      ]);
    });

    it('should give each Safe transaction of one Ethereum transaction its own request, in nonce order', () => {
      const root = storedRequest().root;
      const first = storedRequest(root);
      const second = storedRequest(root);
      const ethereumTransaction = hash();
      const firstTransaction = {
        ...executedTransaction(first),
        nonce: safeNonce - 2,
        transactionHash: ethereumTransaction,
      };
      const secondTransaction = {
        ...executedTransaction(second),
        nonce: safeNonce - 1,
        transactionHash: ethereumTransaction,
      };

      const [secondItem, firstItem] = resolve({
        requests: [second, first],
        transactions: [secondTransaction, firstTransaction],
        events: events({
          configured: [
            configuredBy(secondTransaction, root, now - 1, 3),
            configuredBy(firstTransaction, root, now - 2, 1),
          ],
          // The second request first invalidates the root.
          invalidated: [closingEvent(root, block, now - 1, 2)],
        }),
      });

      expect(firstItem).toMatchObject({
        readyAt: now - 2,
        status: ConfigurationRequestStatus.Cancelled,
      });
      expect(secondItem).toMatchObject({
        readyAt: now - 1,
        status: ConfigurationRequestStatus.Ready,
      });
    });

    describe('with an executed apply or cancel the indexer has not reached', () => {
      const progressBlock = (): number => block + 5;

      function executedCall(
        kind: RootCall['kind'],
        root: Hex,
        blockNumber: number,
        isSuccessful = true,
        executedAt = now - 2,
      ): RootCall {
        return {
          kind,
          guard,
          root,
          transaction: multisigTransactionBuilder()
            .with('safe', safe.address)
            .with('nonce', safeNonce - 1)
            .with('isExecuted', true)
            .with('isSuccessful', isSuccessful)
            .with('blockNumber', blockNumber)
            .with('transactionHash', hash())
            .with('executionDate', new Date(executedAt * 1_000))
            .build(),
        };
      }

      it.each([
        ['apply', 'expired', () => now - expiry - 1],
        ['apply', 'ready', () => now - 1],
        ['apply', 'delayed', () => now + 1],
        ['cancel', 'expired', () => now - expiry - 1],
        ['cancel', 'ready', () => now - 1],
      ] as const)(
        'should keep a request processing while its %s is past the indexed block, instead of %s',
        (kind, _, readyAt) => {
          const request = storedRequest();
          const transaction = executedTransaction(request);
          const call = executedCall(kind, request.root, progressBlock() + 1);

          const [item] = resolve({
            requests: [request],
            transactions: [transaction],
            events: events({
              progressBlock: progressBlock(),
              configured: [configuredBy(transaction, request.root, readyAt())],
            }),
            executedCalls: [call],
          });

          expect(item.status).toBe(ConfigurationRequestStatus.Processing);
          expect(item.transactions[kind]).toEqual([
            expect.objectContaining({
              safeTxHash: call.transaction.safeTxHash,
              isExecuted: true,
              canRunNow: false,
            }),
          ]);
        },
      );

      it('should resolve it from the events once the indexer reaches the apply', () => {
        const request = storedRequest();
        const transaction = executedTransaction(request);
        const call = executedCall('apply', request.root, progressBlock());

        const [item] = resolve({
          requests: [request],
          transactions: [transaction],
          events: events({
            progressBlock: progressBlock(),
            configured: [
              configuredBy(transaction, request.root, now - expiry - 1),
            ],
            applied: [closingEvent(request.root, progressBlock(), now - 1)],
          }),
          executedCalls: [call],
        });

        expect(item.status).toBe(ConfigurationRequestStatus.Applied);
        expect(item.transactions.apply).toEqual([
          expect.objectContaining({ safeTxHash: null }),
        ]);
      });

      it.each([
        ['an indexed block', (root: Hex) => executedCall('apply', root, block)],
        [
          'a reverted transaction',
          (root: Hex) =>
            executedCall('apply', root, progressBlock() + 1, false),
        ],
        [
          'another root',
          () =>
            executedCall('apply', storedRequest().root, progressBlock() + 1),
        ],
      ])('should ignore an executed call in %s', (_, callOf) => {
        const request = storedRequest();
        const transaction = executedTransaction(request);

        const [item] = resolve({
          requests: [request],
          transactions: [transaction],
          events: events({
            progressBlock: progressBlock(),
            configured: [configuredBy(transaction, request.root, now - 1)],
          }),
          executedCalls: [callOf(request.root)],
        });

        expect(item.status).toBe(ConfigurationRequestStatus.Ready);
        expect(item.transactions.apply).toEqual([]);
      });

      it('should leave a request expired when its cancel executed after the expiry', () => {
        const request = storedRequest();
        const transaction = executedTransaction(request);

        const [item] = resolve({
          requests: [request],
          transactions: [transaction],
          events: events({
            progressBlock: progressBlock(),
            configured: [
              configuredBy(transaction, request.root, now - expiry - 2),
            ],
          }),
          executedCalls: [
            executedCall(
              'cancel',
              request.root,
              progressBlock() + 1,
              true,
              now - 1,
            ),
          ],
        });

        expect(item.status).toBe(ConfigurationRequestStatus.Expired);
        expect(item.transactions.cancel).toEqual([]);
      });

      it('should leave a request the root was requested again after as closed', () => {
        const root = storedRequest().root;
        const first = storedRequest(root);
        const second = storedRequest(root);
        const firstTransaction = executedTransaction(first, block);
        const secondTransaction = executedTransaction(second, block + 2);

        const [firstItem, secondItem] = resolve({
          requests: [first, second],
          transactions: [firstTransaction, secondTransaction],
          events: events({
            progressBlock: progressBlock(),
            configured: [
              configuredBy(firstTransaction, root, now - 1),
              configuredBy(secondTransaction, root, now - 1),
            ],
          }),
          executedCalls: [executedCall('apply', root, progressBlock() + 1)],
        });

        expect(firstItem.status).toBe(ConfigurationRequestStatus.Cancelled);
        expect(firstItem.transactions.apply).toEqual([]);
        expect(secondItem.status).toBe(ConfigurationRequestStatus.Processing);
        expect(secondItem.transactions.apply).toHaveLength(1);
      });
    });
  });

  describe('setups', () => {
    it('should report an unexecuted setup as queued', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [queuedTransaction(request)],
        setups: [request],
      });

      expect(item).toEqual(
        expect.objectContaining({
          kind: 'setup',
          status: ConfigurationRequestStatus.Queued,
        }),
      );
    });

    it('should report a setup the indexer has not reached as processing', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [executedTransaction(request)],
        events: events({ progressBlock: block - 1 }),
        setups: [request],
      });

      expect(item).toEqual(
        expect.objectContaining({
          status: ConfigurationRequestStatus.Processing,
          guard,
        }),
      );
    });

    it('should report an indexed setup as applied without a RootConfigured', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [executedTransaction(request)],
        setups: [request],
      });

      expect(item).toEqual(
        expect.objectContaining({
          kind: 'setup',
          status: ConfigurationRequestStatus.Applied,
          guard,
          requestedAt: null,
          readyAt: null,
        }),
      );
    });

    it('should report a reverted setup as failed', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [
          { ...executedTransaction(request), isSuccessful: false },
        ],
        setups: [request],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Failed);
    });

    it('should report a setup replaced at its nonce as replaced', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [queuedTransaction(request, safeNonce - 1)],
        setups: [request],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Replaced);
    });
  });

  describe('queued apply and cancel calls', () => {
    function queuedCall(kind: RootCall['kind'], root: Hex): RootCall {
      return {
        kind,
        guard,
        root,
        transaction: queuedTransaction(storedRequest(root), safeNonce + 1),
      };
    }

    it.each(['apply', 'cancel'] as const)(
      'should link a queued %s to the active request of its root',
      (kind) => {
        const request = storedRequest();
        const transaction = executedTransaction(request);
        const call = queuedCall(kind, request.root);

        const [item] = resolve({
          requests: [request],
          transactions: [transaction],
          events: events({
            configured: [configuredBy(transaction, request.root, now - 1)],
          }),
          queuedCalls: [call],
        });

        expect(item.transactions[kind]).toEqual([
          expect.objectContaining({
            safeTxHash: call.transaction.safeTxHash,
            isExecuted: false,
            canRunNow: false,
          }),
        ]);
      },
    );

    it('should prefer the request holding the root on the guard to a queued one', () => {
      const root = storedRequest().root;
      const held = storedRequest(root);
      const waiting = storedRequest(root);
      const heldTransaction = executedTransaction(held);
      const call = queuedCall('apply', root);

      const [heldItem, waitingItem] = resolve({
        requests: [held, waiting],
        transactions: [heldTransaction, queuedTransaction(waiting)],
        events: events({
          configured: [configuredBy(heldTransaction, root, now - 1)],
        }),
        queuedCalls: [call],
      });

      expect(heldItem.transactions.apply).toHaveLength(1);
      expect(waitingItem.transactions.apply).toEqual([]);
    });

    it('should prefer an executed request whose event is not indexed yet to a queued one', () => {
      const root = storedRequest().root;
      const executed = storedRequest(root);
      const queued = storedRequest(root);
      const call = queuedCall('apply', root);

      const [executedItem, queuedItem] = resolve({
        requests: [executed, queued],
        transactions: [
          executedTransaction(executed),
          queuedTransaction(queued),
        ],
        events: events({ meta: [] }),
        queuedCalls: [call],
      });

      expect(executedItem.status).toBe(ConfigurationRequestStatus.Processing);
      expect(executedItem.transactions.apply).toEqual([
        expect.objectContaining({ safeTxHash: call.transaction.safeTxHash }),
      ]);
      expect(queuedItem.transactions.apply).toEqual([]);
    });

    it('should not link a call to a closed request, nor to the request it is part of', () => {
      const root = storedRequest().root;
      const closed = storedRequest(root);
      const queued = storedRequest(root);
      const closedTransaction = executedTransaction(closed);
      const queuedTx = queuedTransaction(queued);

      const [closedItem, queuedItem] = resolve({
        requests: [closed, queued],
        transactions: [closedTransaction, queuedTx],
        events: events({
          configured: [configuredBy(closedTransaction, root, now - 1)],
          applied: [closingEvent(root, block + 1, now)],
        }),
        // The queued request first invalidates the root.
        queuedCalls: [{ kind: 'cancel', guard, root, transaction: queuedTx }],
      });

      expect(closedItem.transactions.cancel).toEqual([]);
      expect(queuedItem.transactions.cancel).toEqual([]);
    });

    it('should not link a call to a queued request', () => {
      const request = storedRequest();

      const [item] = resolve({
        requests: [request],
        transactions: [queuedTransaction(request)],
        queuedCalls: [queuedCall('apply', request.root)],
      });

      expect(item.transactions.apply).toEqual([]);
    });

    it('should not link a call on another guard', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({
          configured: [configuredBy(transaction, request.root, now - 1)],
        }),
        queuedCalls: [
          {
            ...queuedCall('apply', request.root),
            guard: getAddress(faker.finance.ethereumAddress()),
          },
        ],
      });

      expect(item.transactions.apply).toEqual([]);
    });
  });

  describe('guard removal', () => {
    let allowPolicy: Address;

    beforeEach(() => {
      safe = {
        ...safe,
        chainId: faker.helpers.arrayElement([...POLICY_ENGINE_CHAIN_IDS]),
      };
      allowPolicy = getPolicyContracts(safe.chainId).find(
        (contract) =>
          getPolicyTypeOfContract(safe.chainId, contract) === PolicyType.Allow,
      ) as Address;
    });

    function removalRequest(
      selectors = ['setGuard(address)', 'setModuleGuard(address)'],
    ): StoredConfigurationRequest {
      const request = storedRequest();
      const [configuration] = request.configurations;
      return {
        ...request,
        configurations: selectors.map((selector) => ({
          ...configuration,
          target: safe.address,
          selector: toFunctionSelector(`function ${selector}`),
          policy: allowPolicy,
        })),
      };
    }

    /** {@link request} executed, and its root applied at {@link appliedAt}. */
    function appliedRemoval(
      request: StoredConfigurationRequest,
      appliedAt: number,
      blockNumber = block,
    ): {
      transaction: MultisigTransaction;
      configured: PolicyIndexerRootConfigured;
      applied: PolicyIndexerRootEvent;
    } {
      const transaction = executedTransaction(request, blockNumber);
      return {
        transaction,
        configured: configuredBy(transaction, request.root, appliedAt - 1),
        applied: closingEvent(request.root, blockNumber + 1, appliedAt),
      };
    }

    function guardRemovalTransaction(
      args: { executedAt: number } | { queued: true },
    ): MultisigTransaction {
      const builder = multisigTransactionBuilder().with('safe', safe.address);
      return 'queued' in args
        ? builder
            .with('nonce', safeNonce)
            .with('isExecuted', false)
            .with('isSuccessful', null)
            .with('blockNumber', null)
            .with('transactionHash', null)
            .with('executionDate', null)
            .build()
        : builder
            .with('nonce', safeNonce - 1)
            .with('isExecuted', true)
            .with('isSuccessful', true)
            .with('transactionHash', hash())
            .with('executionDate', new Date(args.executedAt * 1_000))
            .build();
    }

    function resolveRemoval(
      args: Partial<Parameters<typeof resolve>[0]> = {},
    ): ReturnType<typeof resolve> {
      const request = removalRequest();
      const { transaction, configured, applied } = appliedRemoval(
        request,
        now - 10,
      );
      return resolve({
        requests: [request],
        transactions: [transaction],
        events: events({ configured: [configured], applied: [applied] }),
        ...args,
      });
    }

    it('should report an applied removal with the guard still on as guard-removal', () => {
      const [item] = resolveRemoval();

      expect(item).toEqual(
        expect.objectContaining({
          kind: 'removal',
          status: ConfigurationRequestStatus.GuardRemoval,
        }),
      );
      expect(item.transactions.guardRemoval).toEqual([]);
    });

    it('should report a removal with a queued setGuard(0) as guard-removal-pending, linking it', () => {
      const removal = guardRemovalTransaction({ queued: true });

      const [item] = resolveRemoval({ guardRemovals: [removal] });

      expect(item.status).toBe(ConfigurationRequestStatus.GuardRemovalPending);
      expect(item.transactions.guardRemoval).toEqual([
        expect.objectContaining({
          safeTxHash: removal.safeTxHash,
          isExecuted: false,
          canRunNow: true,
        }),
      ]);
    });

    it('should report a removal as removed once a setGuard(0) executed after it applied', () => {
      const removal = guardRemovalTransaction({ executedAt: now - 5 });

      const [item] = resolveRemoval({ guardRemovals: [removal] });

      expect(item.status).toBe(ConfigurationRequestStatus.Removed);
      expect(item.transactions.guardRemoval).toEqual([
        expect.objectContaining({
          safeTxHash: removal.safeTxHash,
          isExecuted: true,
          executedAt: now - 5,
        }),
      ]);
    });

    it('should not report a removal as removed when its setGuard(0) reverted', () => {
      const removal = {
        ...guardRemovalTransaction({ executedAt: now - 5 }),
        isSuccessful: false,
      };

      const [item] = resolveRemoval({ guardRemovals: [removal] });

      expect(item.status).toBe(ConfigurationRequestStatus.GuardRemoval);
    });

    it('should not link a setGuard(0) that executed before the removal applied', () => {
      const [item] = resolveRemoval({
        guardRemovals: [guardRemovalTransaction({ executedAt: now - 20 })],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.GuardRemoval);
      expect(item.transactions.guardRemoval).toEqual([]);
    });

    it('should report a removal as removed when the guard is in neither slot', () => {
      const [item] = resolveRemoval({
        guardSlots: { guard: null, moduleGuard: null },
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Removed);
    });

    it('should report a removal as guard-removal while the guard is only the module guard', () => {
      const [item] = resolveRemoval({
        guardSlots: { guard: null, moduleGuard: guard },
      });

      expect(item.status).toBe(ConfigurationRequestStatus.GuardRemoval);
    });

    it('should report a removal as removed when a setup executed after it applied', () => {
      const request = removalRequest();
      const { transaction, configured, applied } = appliedRemoval(
        request,
        now - 10,
      );
      const setup = storedRequest();
      const setupTransaction = multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('safeTxHash', setup.safeTxHash)
        .with('nonce', safeNonce - 1)
        .with('isExecuted', true)
        .with('isSuccessful', true)
        .with('blockNumber', block + 2)
        .with('transactionHash', hash())
        .with('executionDate', new Date((now - 5) * 1_000))
        .build();

      const items = resolve({
        requests: [request, setup],
        transactions: [transaction, setupTransaction],
        setups: [setup],
        events: events({ configured: [configured], applied: [applied] }),
      });

      expect(
        items.find((item) => item.safeTxHash === request.safeTxHash)?.status,
      ).toBe(ConfigurationRequestStatus.Removed);
    });

    it('should leave an older applied removal applied', () => {
      const older = removalRequest();
      const latest = removalRequest();
      const first = appliedRemoval(older, now - 100, block);
      const second = appliedRemoval(latest, now - 10, block + 10);

      const items = resolve({
        requests: [older, latest],
        transactions: [first.transaction, second.transaction],
        events: events({
          configured: [first.configured, second.configured],
          applied: [first.applied, second.applied],
        }),
      });

      expect(
        items.map(({ safeTxHash, status }) => ({ safeTxHash, status })),
      ).toEqual(
        expect.arrayContaining([
          {
            safeTxHash: older.safeTxHash,
            status: ConfigurationRequestStatus.Applied,
          },
          {
            safeTxHash: latest.safeTxHash,
            status: ConfigurationRequestStatus.GuardRemoval,
          },
        ]),
      );
    });

    it('should not take a request allowing only setGuard as a removal', () => {
      const request = removalRequest(['setGuard(address)']);
      const { transaction, configured, applied } = appliedRemoval(
        request,
        now - 10,
      );

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({ configured: [configured], applied: [applied] }),
      });

      expect(item).toEqual(
        expect.objectContaining({
          kind: 'request',
          status: ConfigurationRequestStatus.Applied,
        }),
      );
    });
  });
});
