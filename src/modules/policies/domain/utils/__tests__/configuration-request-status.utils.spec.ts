// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { type Address, getAddress, type Hex } from 'viem';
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
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import {
  type GuardRequest,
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

  function storedRequest(root?: Hex): GuardRequest {
    const request = storedConfigurationRequestBuilder()
      .with('chainId', safe.chainId)
      .with('safeAddress', safe.address)
      .build();
    return { ...request, guard, ...(root ? { root } : {}) };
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
    requests: Array<GuardRequest>;
    transactions: Array<MultisigTransaction>;
    events?: PolicyIndexerRootEvents;
    rejectedNonces?: Array<number>;
    queuedCalls?: Array<RootCall>;
    executedCalls?: Array<RootCall>;
    eventCalls?: Array<RootCall>;
  }): ReturnType<typeof resolveConfigurationRequests> {
    return resolveConfigurationRequests({
      safe,
      safeNonce,
      requests: args.requests,
      transactions: new Map(args.transactions.map((tx) => [tx.safeTxHash, tx])),
      rejectedNonces: new Set(args.rejectedNonces ?? []),
      events: args.events ?? events({}),
      queuedCalls: args.queuedCalls ?? [],
      executedCalls: args.executedCalls ?? [],
      eventCalls: args.eventCalls ?? [],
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
        guard,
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
      expect(item.requestedAt).toBeNull();
    });

    it('should not take the RootConfigured of the root on another guard', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        // The same transaction also requested the root on another guard.
        events: events({
          configured: [
            {
              ...configuredBy(transaction, request.root, now - 1),
              guard: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        }),
      });

      expect(item).toMatchObject({
        guard,
        status: ConfigurationRequestStatus.Processing,
        requestedAt: null,
      });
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

    it('should link the Safe transaction that applied the root', () => {
      const request = storedRequest();
      const transaction = executedTransaction(request);
      const applied = closingEvent(request.root, block + 1, now);
      const apply = multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safeNonce - 1)
        .with('isExecuted', true)
        .with('isSuccessful', true)
        .with('transactionHash', applied.transactionHash)
        .build();

      const [item] = resolve({
        requests: [request],
        transactions: [transaction],
        events: events({
          configured: [configuredBy(transaction, request.root, now - 1)],
          applied: [applied],
        }),
        eventCalls: [
          { kind: 'apply', guard, root: request.root, transaction: apply },
        ],
      });

      expect(item.status).toBe(ConfigurationRequestStatus.Applied);
      expect(item.transactions.apply).toEqual([
        expect.objectContaining({
          safeTxHash: apply.safeTxHash,
          transactionHash: applied.transactionHash,
          nonce: safeNonce - 1,
          isExecuted: true,
        }),
      ]);
    });

    it('should link a request again that invalidated the root to the request it closed', () => {
      const root = storedRequest().root;
      const first = storedRequest(root);
      const second = storedRequest(root);
      const firstTransaction = executedTransaction(first, block);
      const secondTransaction = executedTransaction(second, block + 10);

      const [firstItem, secondItem] = resolve({
        requests: [first, second],
        transactions: [firstTransaction, secondTransaction],
        events: events({
          configured: [
            configuredBy(firstTransaction, root, now - 2),
            configuredBy(secondTransaction, root, now - 1, 1),
          ],
          invalidated: [
            {
              ...closingEvent(root, block + 10, now - 1),
              transactionHash: secondTransaction.transactionHash as Hex,
            },
          ],
        }),
        eventCalls: [
          { kind: 'cancel', guard, root, transaction: secondTransaction },
        ],
      });

      expect(firstItem.status).toBe(ConfigurationRequestStatus.Cancelled);
      expect(firstItem.transactions.cancel).toEqual([
        expect.objectContaining({ safeTxHash: second.safeTxHash }),
      ]);
      expect(secondItem.transactions.cancel).toEqual([]);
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

    it.each(['apply', 'cancel'] as const)(
      'should not link a queued %s of the root on another guard',
      (kind) => {
        const request = storedRequest();
        const transaction = executedTransaction(request);
        const call = {
          ...queuedCall(kind, request.root),
          guard: getAddress(faker.finance.ethereumAddress()),
        };

        const [item] = resolve({
          requests: [request],
          transactions: [transaction],
          events: events({
            configured: [configuredBy(transaction, request.root, now - 1)],
          }),
          queuedCalls: [call],
        });

        expect(item.transactions[kind]).toEqual([]);
      },
    );

    it.each(['apply', 'cancel'] as const)(
      'should link a queued %s to the expired request of its root',
      (kind) => {
        const request = storedRequest();
        const transaction = executedTransaction(request);
        const call = queuedCall(kind, request.root);

        const [item] = resolve({
          requests: [request],
          transactions: [transaction],
          events: events({
            configured: [configuredBy(transaction, request.root, now - expiry)],
          }),
          queuedCalls: [call],
        });

        expect(item.status).toBe(ConfigurationRequestStatus.Expired);
        expect(item.transactions[kind]).toEqual([
          expect.objectContaining({ safeTxHash: call.transaction.safeTxHash }),
        ]);
      },
    );

    it('should link a queued call to the latest expired request of its root', () => {
      const root = storedRequest().root;
      const older = storedRequest(root);
      const latest = storedRequest(root);
      const olderTransaction = executedTransaction(older, block);
      const latestTransaction = executedTransaction(latest, block + 1);
      const call = queuedCall('cancel', root);

      // Stored out of order: the latest is picked by when it was requested.
      const [latestItem, olderItem] = resolve({
        requests: [latest, older],
        transactions: [olderTransaction, latestTransaction],
        events: events({
          configured: [
            {
              ...configuredBy(olderTransaction, root, now - 2 * expiry),
              executedAt: now - 2 * expiry,
            },
            {
              ...configuredBy(latestTransaction, root, now - expiry),
              executedAt: now - expiry,
            },
          ],
        }),
        queuedCalls: [call],
      });

      expect(olderItem.status).toBe(ConfigurationRequestStatus.Expired);
      expect(latestItem.status).toBe(ConfigurationRequestStatus.Expired);
      expect(olderItem.transactions.cancel).toEqual([]);
      expect(latestItem.transactions.cancel).toHaveLength(1);
    });

    it.each(['apply', 'cancel'] as const)(
      'should prefer the live request of the root to an expired one for a queued %s',
      (kind) => {
        const root = storedRequest().root;
        const expired = storedRequest(root);
        const live = storedRequest(root);
        const expiredTransaction = executedTransaction(expired, block);
        const liveTransaction = executedTransaction(live, block + 1);
        const call = queuedCall(kind, root);

        const [expiredItem, liveItem] = resolve({
          requests: [expired, live],
          transactions: [expiredTransaction, liveTransaction],
          events: events({
            configured: [
              configuredBy(expiredTransaction, root, now - expiry),
              {
                ...configuredBy(liveTransaction, root, now - 1),
                executedAt: now,
              },
            ],
          }),
          queuedCalls: [call],
        });

        expect(expiredItem.status).toBe(ConfigurationRequestStatus.Expired);
        expect(liveItem.status).toBe(ConfigurationRequestStatus.Ready);
        expect(expiredItem.transactions[kind]).toEqual([]);
        expect(liveItem.transactions[kind]).toEqual([
          expect.objectContaining({ safeTxHash: call.transaction.safeTxHash }),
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
});
