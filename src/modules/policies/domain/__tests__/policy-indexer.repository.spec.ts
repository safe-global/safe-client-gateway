// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { ZodError } from 'zod';
import type { ILoggingService } from '#/logging/logging.interface';
import type { PolicyIndexerApi } from '#/modules/policies/datasources/policy-indexer-api.service';
import {
  rawIndexerConfigurationRootBuilder,
  rawIndexerRootConfiguredBuilder,
  rawIndexerRootEventBuilder,
  rawIndexerRootRequestBuilder,
} from '#/modules/policies/domain/entities/indexer/__tests__/configuration-root.builder';
import { rawIndexerGuardEnforcedPolicyBuilder } from '#/modules/policies/domain/entities/indexer/__tests__/guard-enforced-policy.builder';
import {
  rawIndexerMetaBuilder,
  rawPolicyIndexerResponse,
  rawPolicyIndexerRootEventsResponse,
} from '#/modules/policies/domain/entities/indexer/__tests__/policy-indexer-state.builder';
import {
  rawIndexerSafeAllowanceBuilder,
  rawIndexerSafeDelegateBuilder,
} from '#/modules/policies/domain/entities/indexer/__tests__/safe-allowance.builder';
import { PolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository';
import { rawify } from '#/validation/entities/raw.entity';

const mockPolicyIndexerApi = {
  getState: vi.fn(),
  getRootEvents: vi.fn(),
  clearState: vi.fn(),
} as MockedObject<PolicyIndexerApi>;

const mockLoggingService = {
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
} as MockedObject<ILoggingService>;

const SEPOLIA = '11155111';

describe('PolicyIndexerRepository', () => {
  let target: PolicyIndexerRepository;
  const safe = getAddress(faker.finance.ethereumAddress());

  beforeEach(() => {
    vi.resetAllMocks();
    mockPolicyIndexerApi.getState.mockResolvedValue(
      rawify(rawPolicyIndexerResponse()),
    );
    mockPolicyIndexerApi.getRootEvents.mockResolvedValue(
      rawify(rawPolicyIndexerRootEventsResponse()),
    );
    target = new PolicyIndexerRepository(
      mockPolicyIndexerApi,
      mockLoggingService,
    );
  });

  /** The guard-policy kinds the reads below ask for. */
  const guardPolicyKinds = ['ERC20_TRANSFER', 'COSIGNER'] as const;

  describe('get policies request', () => {
    it('should read the state of every requested safe in one call', async () => {
      await target.getState({
        safes: [
          { chainId: SEPOLIA, address: safe },
          { chainId: '137', address: safe },
        ],
        guardPolicyKinds,
      });

      expect(mockPolicyIndexerApi.getState).toHaveBeenCalledTimes(1);
    });

    it('should checksum the addresses it asks for', async () => {
      // The indexer stores addresses checksummed and a lower-cased address in a
      // filter matches nothing *and returns no error*.
      await target.getState({
        safes: [
          { chainId: SEPOLIA, address: safe.toLowerCase() as `0x${string}` },
        ],
        guardPolicyKinds,
      });

      expect(mockPolicyIndexerApi.getState).toHaveBeenCalledWith({
        guardPolicyKinds,
        safes: [{ chainId: SEPOLIA, address: safe }],
      });
    });

    it('should ask for a repeated pair once', async () => {
      await target.getState({
        safes: [
          { chainId: SEPOLIA, address: safe },
          { chainId: SEPOLIA, address: safe.toLowerCase() as `0x${string}` },
        ],
        guardPolicyKinds,
      });

      expect(mockPolicyIndexerApi.getState).toHaveBeenCalledWith({
        guardPolicyKinds,
        safes: [{ chainId: SEPOLIA, address: safe }],
      });
    });

    it('should return empty state without a request when no safe is given', async () => {
      await expect(
        target.getState({ safes: [], guardPolicyKinds }),
      ).resolves.toStrictEqual({
        meta: [],
        allowances: [],
        delegates: [],
        guardPolicyBindings: [],
        roots: [],
      });
      expect(mockPolicyIndexerApi.getState).not.toHaveBeenCalled();
    });

    it('should propagate a failed read', async () => {
      mockPolicyIndexerApi.getState.mockRejectedValue(
        new Error('Service unavailable'),
      );

      await expect(
        target.getState({
          safes: [{ chainId: SEPOLIA, address: safe }],
          guardPolicyKinds,
        }),
      ).rejects.toThrow('Service unavailable');
    });
  });

  describe('invalidation', () => {
    it('should forget the state of one safe', async () => {
      await target.clearState({ chainId: SEPOLIA, safeAddress: safe });

      expect(mockPolicyIndexerApi.clearState).toHaveBeenCalledWith({
        chainId: SEPOLIA,
        safeAddress: safe,
      });
    });
  });

  describe('configuration roots', () => {
    it('should parse the configuration roots', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .with('readyAt', '1787585100')
        .with('expiresAt', '1788189900')
        .with('status', 'APPLIED')
        .build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ ConfigurationRoot: [root] })),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.roots).toStrictEqual([
        {
          chainId: SEPOLIA,
          safe,
          guard: getAddress(root.guard),
          root: root.root,
          readyAt: 1787585100,
          expiresAt: 1788189900,
          status: 'APPLIED',
          requestedAt: null,
        },
      ]);
    });

    it('should fold in the block time of the request that set readyAt', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .build();
      const request = rawIndexerRootRequestBuilder(root).build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            ConfigurationRoot: [root],
            RootRequest: [request],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.roots[0].requestedAt).toBe(Number(request.blockTimestamp));
    });

    it('should ignore an earlier request of the same root', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .build();
      const earlier = rawIndexerRootRequestBuilder(root)
        .with('timestamp', String(Number(root.readyAt) - 86_400))
        .build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            ConfigurationRoot: [root],
            RootRequest: [earlier],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.roots[0].requestedAt).toBeNull();
    });

    it('should ignore a request of the same root on another chain', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .build();
      const request = rawIndexerRootRequestBuilder(root).build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            ConfigurationRoot: [root],
            RootRequest: [
              { ...request, id: request.id.replace(/^\d+_/, '137_') },
            ],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.roots[0].requestedAt).toBeNull();
    });

    it.each(['safe', 'guard'] as const)(
      'should ignore a request of the same root by another %s',
      async (field) => {
        const root = rawIndexerConfigurationRootBuilder()
          .with('safe', safe)
          .build();
        const request = rawIndexerRootRequestBuilder(root)
          .with(field, getAddress(faker.finance.ethereumAddress()))
          .build();
        mockPolicyIndexerApi.getState.mockResolvedValue(
          rawify(
            rawPolicyIndexerResponse({
              ConfigurationRoot: [root],
              RootRequest: [request],
            }),
          ),
        );

        const result = await target.getState({
          safes: [{ chainId: SEPOLIA, address: safe }],
          guardPolicyKinds,
        });

        expect(result.roots[0].requestedAt).toBeNull();
      },
    );

    it('should lower-case the root, as CGW stores it', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .build();
      const upperCased = `0x${root.root.slice(2).toUpperCase()}`;
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            ConfigurationRoot: [{ ...root, root: upperCased }],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.roots[0].root).toBe(root.root.toLowerCase());
    });

    it('should drop a root with an unknown status', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .with('status', faker.string.alpha({ length: 8, casing: 'upper' }))
        .build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ ConfigurationRoot: [root] })),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.roots).toStrictEqual([]);
    });
  });

  describe('conversions', () => {
    it('should convert chainId from a number to a string', async () => {
      const allowance = rawIndexerSafeAllowanceBuilder()
        .with('chainId', 137)
        .build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ SafeAllowance: [allowance] })),
      );

      const result = await target.getState({
        safes: [{ chainId: '137', address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances[0].chainId).toBe('137');
    });

    it('should keep base units as strings', async () => {
      // 10^24 does not survive a round trip through a number.
      const amount = (10n ** 24n).toString();
      const allowance = rawIndexerSafeAllowanceBuilder()
        .with('amount', amount)
        .with('spent', '0')
        .with('remaining', amount)
        .build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ SafeAllowance: [allowance] })),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances[0].amount).toBe(amount);
      expect(result.allowances[0].remaining).toBe(amount);
    });

    it('should convert minutes and seconds to numbers', async () => {
      const allowance = rawIndexerSafeAllowanceBuilder()
        .with('resetTimeMinutes', '1440')
        .with('lastResetMin', '29793086')
        .with('createdAt', '1787585100')
        .with('updatedAt', '1787585160')
        .build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ SafeAllowance: [allowance] })),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances[0]).toMatchObject({
        resetTimeMinutes: 1440,
        lastResetMin: 29793086,
        createdAt: 1787585100,
        updatedAt: 1787585160,
      });
    });

    it('should drop a row whose integer column exceeds the safe range', async () => {
      // Truncating it would produce a plausible, wrong reset boundary.
      const allowance = rawIndexerSafeAllowanceBuilder()
        .with('lastResetMin', (2n ** 64n).toString())
        .build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ SafeAllowance: [allowance] })),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances).toStrictEqual([]);
    });
  });

  describe('leniency', () => {
    it('should keep the readable rows of a field and drop the rest', async () => {
      const readable = rawIndexerSafeDelegateBuilder().build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            SafeDelegate: [readable, { safe: 'not-an-address' }],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.delegates).toHaveLength(1);
      expect(result.delegates[0].delegate).toBe(readable.delegate);
    });

    it('should log what it dropped, and from which field', async () => {
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ SafeDelegate: [{ nope: true }] })),
      );

      await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Dropped unreadable policy indexer rows',
          field: 'SafeDelegate',
          dropped: 1,
          of: 1,
        }),
      );
    });

    it('should read a reset phase it does not know as UNKNOWN', async () => {
      // Pessimistic: an unverified boundary is not reported as exact.
      // A phase no release of CGW knows, so it cannot come from the builder.
      const allowance = {
        ...rawIndexerSafeAllowanceBuilder().build(),
        resetPhase: 'SOMETHING_NEW',
      };
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ SafeAllowance: [allowance] })),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances[0].resetPhase).toBe('UNKNOWN');
    });

    it('should fail the read when the envelope itself is unreadable', async () => {
      // A missing root field is a contract change, not a row CGW can skip.
      mockPolicyIndexerApi.getState.mockResolvedValue(rawify({ _meta: [] }));

      await expect(
        target.getState({
          safes: [{ chainId: SEPOLIA, address: safe }],
          guardPolicyKinds,
        }),
      ).rejects.toThrow(ZodError);
    });
  });

  describe('the delegate registration', () => {
    /** A raw allowance and the raw delegate row that registers its spender. */
    function pair(active: boolean): {
      allowance: ReturnType<typeof rawIndexerSafeAllowanceBuilder>;
      delegate: ReturnType<typeof rawIndexerSafeDelegateBuilder>;
    } {
      const allowance = rawIndexerSafeAllowanceBuilder()
        .with('chainId', Number(SEPOLIA))
        .with('safe', safe);

      return {
        allowance,
        delegate: rawIndexerSafeDelegateBuilder()
          .with('chainId', Number(SEPOLIA))
          .with('safe', safe)
          .with('module', allowance.build().module)
          .with('delegate', allowance.build().delegate)
          .with('active', active),
      };
    }

    it('should fold an active registration onto the allowance', async () => {
      // The indexer stopped mirroring it onto the allowance row, so the flag is
      // CGW's own join of the two root fields.
      const { allowance, delegate } = pair(true);
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            SafeAllowance: [allowance.build()],
            SafeDelegate: [delegate.build()],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances[0].isDelegateActive).toBe(true);
    });

    it('should fold a deregistered delegate onto the allowance', async () => {
      const { allowance, delegate } = pair(false);
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            SafeAllowance: [allowance.build()],
            SafeDelegate: [delegate.build()],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances[0].isDelegateActive).toBe(false);
    });

    it('should read an allowance with no registration at all as inactive', async () => {
      // RemoveDelegate unlinks the node and leaves the limit behind, so a
      // missing row is a removed delegate rather than an unknown one.
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            SafeAllowance: [rawIndexerSafeAllowanceBuilder().build()],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances[0].isDelegateActive).toBe(false);
    });

    it('should not borrow the registration of another module deployment', async () => {
      // Two deployments hold independent state, so a delegate registered on one
      // says nothing about the same address on the other.
      const { allowance, delegate } = pair(true);
      const elsewhere = delegate
        .with('module', getAddress(faker.finance.ethereumAddress()))
        .build();
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            SafeAllowance: [allowance.build()],
            SafeDelegate: [elsewhere],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.allowances[0].isDelegateActive).toBe(false);
    });
  });

  describe('guard policy bindings', () => {
    /** Reads the bindings of `safe` from a response holding {@link rows}. */
    function readBindings(
      rows: Array<unknown>,
    ): ReturnType<typeof target.getState> {
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(rawPolicyIndexerResponse({ GuardPolicyBinding: rows })),
      );
      return target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });
    }

    it('should parse the recipient list of a token allowlist', async () => {
      const recipient = getAddress(faker.finance.ethereumAddress());
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('kind', 'ERC20_TRANSFER')
        .with('state', {
          recipients: [{ account: recipient, permission: 'ONCE' }],
        })
        .build();

      const result = await readBindings([binding]);

      expect(result.guardPolicyBindings).toHaveLength(1);
      expect(result.guardPolicyBindings[0]).toMatchObject({
        kind: 'ERC20_TRANSFER',
        state: { recipients: [{ account: recipient, permission: 'ONCE' }] },
      });
    });

    it('should parse the cosigner of a cosigner policy', async () => {
      const cosigner = getAddress(faker.finance.ethereumAddress());
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('kind', 'COSIGNER')
        .with('state', { cosigner })
        .build();

      const result = await readBindings([binding]);

      expect(result.guardPolicyBindings[0]).toMatchObject({
        kind: 'COSIGNER',
        state: { cosigner },
      });
    });

    it('should keep a binding whose kind carries no configuration CGW reads', async () => {
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('kind', 'ALLOW')
        .with('state', null)
        .build();

      const result = await readBindings([binding]);

      expect(result.guardPolicyBindings[0]).toMatchObject({
        kind: 'ALLOW',
        state: null,
      });
    });

    it('should drop a binding whose state is not the shape its kind implies', async () => {
      // The indexer's registry and CGW disagree about the policy address.
      const readable = rawIndexerGuardEnforcedPolicyBuilder().build();
      const unreadable = rawIndexerGuardEnforcedPolicyBuilder()
        .with('kind', 'COSIGNER')
        .with('state', { recipients: [] })
        .build();

      const result = await readBindings([readable, unreadable]);

      expect(result.guardPolicyBindings).toHaveLength(1);
      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Dropped unreadable policy indexer rows',
          field: 'GuardPolicyBinding',
          dropped: 1,
          of: 2,
        }),
      );
    });

    it('should drop an allowlist whose permission it does not know', async () => {
      // `permission` is inside the indexer's jsonb, so a new value arrives with
      // no schema signal. Guessing between a single-use and an open-ended grant
      // would misreport what the Safe actually permits.
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('kind', 'ERC20_TRANSFER')
        .with('state', {
          recipients: [
            {
              account: getAddress(faker.finance.ethereumAddress()),
              permission: faker.string.alpha({ length: 8, casing: 'upper' }),
            },
          ],
        })
        .build();

      const result = await readBindings([binding]);

      expect(result.guardPolicyBindings).toStrictEqual([]);
    });

    it('should drop a binding of a kind it does not know', async () => {
      // A kind added by a newer indexer release, which no release of CGW knows.
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('kind', faker.string.alpha({ length: 12, casing: 'upper' }))
        .build();

      const result = await readBindings([binding]);

      expect(result.guardPolicyBindings).toStrictEqual([]);
    });
  });

  describe('fields', () => {
    it('should report the indexing progress of every chain', async () => {
      mockPolicyIndexerApi.getState.mockResolvedValue(
        rawify(
          rawPolicyIndexerResponse({
            _meta: [
              rawIndexerMetaBuilder().with('chainId', 11155111).build(),
              rawIndexerMetaBuilder()
                .with('chainId', 137)
                .with('progressBlock', 10)
                .with('sourceBlock', 42)
                .build(),
            ],
          }),
        ),
      );

      const result = await target.getState({
        safes: [{ chainId: SEPOLIA, address: safe }],
        guardPolicyKinds,
      });

      expect(result.meta.map((meta) => meta.chainId)).toStrictEqual([
        '11155111',
        '137',
      ]);
      expect(result.meta[1]).toMatchObject({
        progressBlock: 10,
        sourceBlock: 42,
      });
    });
  });

  describe('getRootEvents', () => {
    it('should return empty root events without a request when no safe is given', async () => {
      await expect(target.getRootEvents({ safes: [] })).resolves.toStrictEqual({
        meta: [],
        roots: [],
        configured: [],
        applied: [],
        invalidated: [],
      });
      expect(mockPolicyIndexerApi.getRootEvents).not.toHaveBeenCalled();
    });

    it('should ask for each checksummed safe once', async () => {
      await target.getRootEvents({
        safes: [
          { chainId: SEPOLIA, address: safe.toLowerCase() as `0x${string}` },
          { chainId: SEPOLIA, address: safe },
          { chainId: '137', address: safe },
        ],
      });

      expect(mockPolicyIndexerApi.getRootEvents).toHaveBeenCalledTimes(1);
      expect(mockPolicyIndexerApi.getRootEvents).toHaveBeenCalledWith({
        safes: [
          { chainId: SEPOLIA, address: safe },
          { chainId: '137', address: safe },
        ],
      });
    });

    it('should parse the meta, roots and every kind of root event', async () => {
      const meta = rawIndexerMetaBuilder().build();
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .build();
      const configured = rawIndexerRootConfiguredBuilder(root).build();
      const applied = rawIndexerRootEventBuilder(root).build();
      const invalidated = rawIndexerRootEventBuilder(root).build();
      mockPolicyIndexerApi.getRootEvents.mockResolvedValue(
        rawify(
          rawPolicyIndexerRootEventsResponse({
            _meta: [meta],
            ConfigurationRoot: [root],
            RootConfigured: [configured],
            RootApplied: [applied],
            RootInvalidated: [invalidated],
          }),
        ),
      );

      const result = await target.getRootEvents({
        safes: [{ chainId: SEPOLIA, address: safe }],
      });

      /** The parsed form of a raw `RootApplied` or `RootInvalidated`. */
      const parsedEvent = (event: typeof applied): Record<string, unknown> => ({
        chainId: SEPOLIA,
        safe,
        guard: getAddress(root.guard),
        root: root.root,
        blockNumber: event.blockNumber,
        logIndex: event.logIndex,
        executedAt: Number(event.blockTimestamp),
        transactionHash: event.transactionHash,
      });
      expect(result).toStrictEqual({
        meta: [
          {
            chainId: SEPOLIA,
            progressBlock: meta.progressBlock,
            sourceBlock: meta.sourceBlock,
            isReady: meta.isReady,
          },
        ],
        roots: [
          {
            chainId: SEPOLIA,
            safe,
            guard: getAddress(root.guard),
            root: root.root,
            readyAt: Number(root.readyAt),
            expiresAt: Number(root.expiresAt),
            status: 'PENDING',
          },
        ],
        configured: [
          {
            ...parsedEvent(configured),
            readyAt: Number(root.readyAt),
          },
        ],
        applied: [parsedEvent(applied)],
        invalidated: [parsedEvent(invalidated)],
      });
    });

    it('should read the chain of an event from its id', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('chainId', 137)
        .with('safe', safe)
        .build();
      mockPolicyIndexerApi.getRootEvents.mockResolvedValue(
        rawify(
          rawPolicyIndexerRootEventsResponse({
            RootApplied: [rawIndexerRootEventBuilder(root).build()],
          }),
        ),
      );

      const result = await target.getRootEvents({
        safes: [{ chainId: '137', address: safe }],
      });

      expect(result.applied[0].chainId).toBe('137');
    });

    it('should lower-case the transaction hash and the root', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .build();
      const event = rawIndexerRootEventBuilder(root).build();
      const upperCased = (hex: string): string =>
        `0x${hex.slice(2).toUpperCase()}`;
      mockPolicyIndexerApi.getRootEvents.mockResolvedValue(
        rawify(
          rawPolicyIndexerRootEventsResponse({
            ConfigurationRoot: [{ ...root, root: upperCased(root.root) }],
            RootInvalidated: [
              {
                ...event,
                root: upperCased(event.root),
                transactionHash: upperCased(event.transactionHash),
              },
            ],
          }),
        ),
      );

      const result = await target.getRootEvents({
        safes: [{ chainId: SEPOLIA, address: safe }],
      });

      expect(result.roots[0].root).toBe(root.root.toLowerCase());
      expect(result.invalidated[0]).toMatchObject({
        root: root.root.toLowerCase(),
        transactionHash: event.transactionHash.toLowerCase(),
      });
    });

    it('should drop and log a root event it cannot read', async () => {
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .build();
      const readable = rawIndexerRootEventBuilder(root).build();
      const withoutTransaction = {
        ...rawIndexerRootEventBuilder(root).build(),
        transactionHash: null,
      };
      mockPolicyIndexerApi.getRootEvents.mockResolvedValue(
        rawify(
          rawPolicyIndexerRootEventsResponse({
            RootApplied: [readable, withoutTransaction],
          }),
        ),
      );

      const result = await target.getRootEvents({
        safes: [{ chainId: SEPOLIA, address: safe }],
      });

      expect(result.applied).toHaveLength(1);
      expect(result.applied[0].transactionHash).toBe(readable.transactionHash);
      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Dropped unreadable policy indexer rows',
          field: 'RootApplied',
          dropped: 1,
          of: 2,
        }),
      );
    });

    it('should drop a RootConfigured without its timestamp', async () => {
      // Without it the request's readyAt is unknown.
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', safe)
        .build();
      mockPolicyIndexerApi.getRootEvents.mockResolvedValue(
        rawify(
          rawPolicyIndexerRootEventsResponse({
            RootConfigured: [rawIndexerRootEventBuilder(root).build()],
          }),
        ),
      );

      const result = await target.getRootEvents({
        safes: [{ chainId: SEPOLIA, address: safe }],
      });

      expect(result.configured).toStrictEqual([]);
    });

    it('should fail the read when the envelope itself is unreadable', async () => {
      mockPolicyIndexerApi.getRootEvents.mockResolvedValue(
        rawify({ _meta: [], ConfigurationRoot: [] }),
      );

      await expect(
        target.getRootEvents({
          safes: [{ chainId: SEPOLIA, address: safe }],
        }),
      ).rejects.toThrow(ZodError);
    });

    it('should propagate a failed read', async () => {
      mockPolicyIndexerApi.getRootEvents.mockRejectedValue(
        new Error('Service unavailable'),
      );

      await expect(
        target.getRootEvents({
          safes: [{ chainId: SEPOLIA, address: safe }],
        }),
      ).rejects.toThrow('Service unavailable');
    });
  });
});
