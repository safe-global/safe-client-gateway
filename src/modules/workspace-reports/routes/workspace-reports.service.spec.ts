// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import type { Balance } from '#/modules/balances/domain/entities/balance.entity';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { appBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-balance.builder';
import { appPositionBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position.builder';
import { appPositionGroupBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position-group.builder';
import { portfolioSnapshotBuilder } from '#/modules/portfolio/domain/entities/__tests__/portfolio-snapshot.builder';
import { tokenBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-balance.builder';
import { tokenInfoBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-info.builder';
import type { AppBalance } from '#/modules/portfolio/domain/entities/app-balance.entity';
import type { PortfolioSnapshot } from '#/modules/portfolio/domain/entities/portfolio-snapshot.entity';
import type { TokenBalance } from '#/modules/portfolio/domain/entities/token-balance.entity';
import type { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import type { IAddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository.interface';
import { addressBookItemBuilder } from '#/modules/spaces/domain/address-books/entities/__tests__/address-book-item.db.builder';
import type { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import { memberBuilder } from '#/modules/users/datasources/entities/__tests__/member.entity.db.builder';
import type { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import type { SpaceReportSafe } from '#/modules/workspace-reports/routes/entities/workspace-report.dto.entity';
import { WorkspaceReportMapper } from '#/modules/workspace-reports/routes/workspace-report.mapper';
import { WorkspaceReportsService } from '#/modules/workspace-reports/routes/workspace-reports.service';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

const mockMembersRepository = {
  findOne: vi.fn(),
} as MockedObject<IMembersRepository>;

const mockSpaceSafesRepository = {
  findBySpaceId: vi.fn(),
} as MockedObject<ISpaceSafesRepository>;

const mockAddressBookItemsRepository = {
  findByAddresses: vi.fn(),
} as MockedObject<IAddressBookItemsRepository>;

const mockChainsRepository = {
  getChain: vi.fn(),
} as MockedObject<IChainsRepository>;

const mockZerionRepository = {
  getChainIdToNetworkMapping: vi.fn(),
} as MockedObject<IZerionRepository>;

const mockPortfolioRepository = {
  getPortfolioSnapshot: vi.fn(),
} as MockedObject<IPortfolioRepository>;

const mockBalancesRepository = {
  getBalances: vi.fn(),
} as MockedObject<IBalancesRepository>;

const mockLoggingService = {
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
} as MockedObject<ILoggingService>;

const [zerionChainId, otherZerionChainId, txServiceChainId, testnetChainId] =
  faker.helpers.uniqueArray(
    () => faker.string.numeric({ length: { min: 1, max: 9 } }),
    4,
  );

const chainsById: Record<string, Chain> = {
  [zerionChainId]: chainBuilder()
    .with('chainId', zerionChainId)
    .with('isTestnet', false)
    .build(),
  [otherZerionChainId]: chainBuilder()
    .with('chainId', otherZerionChainId)
    .with('isTestnet', false)
    .build(),
  [txServiceChainId]: chainBuilder()
    .with('chainId', txServiceChainId)
    .with('isTestnet', false)
    .build(),
  [testnetChainId]: chainBuilder()
    .with('chainId', testnetChainId)
    .with('isTestnet', true)
    .build(),
};

/** A whole fiat amount, so expected totals are plain integer sums. */
const fiat = (): number => faker.number.int({ min: 1, max: 1_000_000 });

const newAddress = (): Address => getAddress(faker.finance.ethereumAddress());

const token = (chainId: string, value: number | null): TokenBalance =>
  tokenBalanceBuilder()
    .with('tokenInfo', tokenInfoBuilder().with('chainId', chainId).build())
    .with('balanceFiat', value === null ? undefined : String(value))
    .with('price', value === null ? undefined : String(fiat()))
    .build();

const position = (
  chainId: string,
  value: number,
  type = faker.word.noun(),
): AppBalance =>
  appBalanceBuilder()
    .with('groups', [
      appPositionGroupBuilder()
        .with('items', [
          appPositionBuilder()
            .with(
              'tokenInfo',
              tokenInfoBuilder().with('chainId', chainId).build(),
            )
            .with('type', type)
            .with('balanceFiat', String(value))
            .build(),
        ])
        .build(),
    ])
    .build();

const snapshotOf = (args: {
  tokens?: Array<TokenBalance>;
  positions?: Array<AppBalance>;
}): PortfolioSnapshot =>
  portfolioSnapshotBuilder()
    .with('tokenBalances', args.tokens ?? [])
    .with('positionBalances', args.positions ?? [])
    .build();

/** A raw balance that is never zero: zero balances are left out of a Safe. */
const heldBalance = (): string => String(faker.number.int({ min: 1 }));

const erc20 = (value: number | null): Balance =>
  balanceBuilder()
    .with('balance', heldBalance())
    .with('fiatBalance', value === null ? null : String(value))
    .with('fiatConversion', value === null ? null : String(fiat()))
    .build();

describe('WorkspaceReportsService', () => {
  const spaceId = faker.number.int({ min: 1 });
  const authPayloadDto = siweAuthPayloadDtoBuilder().build();
  const authPayload = new AuthPayload(authPayloadDto);
  let fakeConfigurationService: FakeConfigurationService;
  let service: WorkspaceReportsService;
  let chainNotFound: string;

  const buildService = (): WorkspaceReportsService =>
    new WorkspaceReportsService(
      mockMembersRepository,
      mockSpaceSafesRepository,
      mockAddressBookItemsRepository,
      mockChainsRepository,
      mockZerionRepository,
      mockPortfolioRepository,
      mockBalancesRepository,
      new WorkspaceReportMapper(),
      fakeConfigurationService,
      mockLoggingService,
    );

  const givenSafes = (
    safes: Array<{ chainId: string; address: Address }>,
  ): void => {
    mockSpaceSafesRepository.findBySpaceId.mockResolvedValue(safes);
  };

  const givenSnapshots = (
    snapshots: Record<Address, PortfolioSnapshot | Error>,
  ): void => {
    mockPortfolioRepository.getPortfolioSnapshot.mockImplementation(
      ({ address }) => {
        const snapshot = snapshots[address];
        return snapshot instanceof Error
          ? Promise.reject(snapshot)
          : Promise.resolve(snapshot);
      },
    );
  };

  const safeOf = (
    safes: Array<SpaceReportSafe>,
    chainId: string,
    address: Address,
  ): SpaceReportSafe | undefined =>
    safes.find((safe) => safe.chainId === chainId && safe.address === address);

  beforeEach(() => {
    vi.resetAllMocks();
    fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set(
      'workspaceReports.batchSize',
      faker.number.int({ min: 1, max: 3 }),
    );
    fakeConfigurationService.set('features.zerion', true);
    fakeConfigurationService.set('features.zerionTestnets', false);
    service = buildService();

    mockMembersRepository.findOne.mockResolvedValue(
      memberBuilder().with('id', Number(authPayloadDto.sub)).build(),
    );
    mockAddressBookItemsRepository.findByAddresses.mockResolvedValue([]);
    chainNotFound = faker.lorem.sentence();
    mockChainsRepository.getChain.mockImplementation((chainId) => {
      const chain = chainsById[chainId];
      return chain
        ? Promise.resolve(chain)
        : Promise.reject(new Error(chainNotFound));
    });
    mockZerionRepository.getChainIdToNetworkMapping.mockResolvedValue({
      [zerionChainId]: faker.word.noun(),
      [otherZerionChainId]: faker.word.noun(),
    });
  });

  it('rejects a caller who is not an active member', async () => {
    mockMembersRepository.findOne.mockResolvedValue(null);

    await expect(service.getNow(authPayload, spaceId)).rejects.toThrow(
      new HttpExceptionNoLog(
        'User is not a member of this workspace',
        HttpStatus.FORBIDDEN,
      ),
    );
    expect(mockSpaceSafesRepository.findBySpaceId).not.toHaveBeenCalled();
  });

  it('returns an empty USD report for a Workspace without Safes', async () => {
    givenSafes([]);

    const report = await service.getNow(authPayload, spaceId);

    expect(report).toEqual({
      currency: 'USD',
      generatedAt: expect.any(String),
      total: '0',
      safes: [],
    });
  });

  it('keeps only the tokens and positions of the row chain from a Zerion snapshot', async () => {
    const address = newAddress();
    const ownToken = token(zerionChainId, fiat());
    const ownPositionValue = fiat();
    const ownPosition = position(zerionChainId, ownPositionValue);
    const snapshot = snapshotOf({
      tokens: [ownToken, token(otherZerionChainId, fiat())],
      positions: [ownPosition, position(otherZerionChainId, fiat())],
    });
    givenSafes([{ chainId: zerionChainId, address }]);
    givenSnapshots({ [address]: snapshot });

    const report = await service.getNow(authPayload, spaceId);

    const ownItem = ownPosition.groups[0].items[0];
    expect(report.safes).toHaveLength(1);
    expect(report.safes[0]).toEqual({
      chainId: zerionChainId,
      address,
      name: null,
      status: 'ok',
      fetchedAt: new Date(snapshot.fetchedAt).toISOString(),
      total: String(Number(ownToken.balanceFiat) + ownPositionValue),
      assets: expect.arrayContaining([
        {
          kind: 'token',
          protocol: null,
          positionType: null,
          tokenAddress: ownToken.tokenInfo.address,
          symbol: ownToken.tokenInfo.symbol,
          name: ownToken.tokenInfo.name,
          decimals: ownToken.tokenInfo.decimals,
          logoUri: ownToken.tokenInfo.logoUri,
          balance: ownToken.balance,
          price: ownToken.price,
          value: ownToken.balanceFiat,
        },
        {
          kind: 'position',
          protocol: ownPosition.appInfo.name,
          positionType: ownItem.type,
          tokenAddress: ownItem.tokenInfo.address,
          symbol: ownItem.tokenInfo.symbol,
          name: ownItem.tokenInfo.name,
          decimals: ownItem.tokenInfo.decimals,
          logoUri: ownItem.tokenInfo.logoUri,
          balance: ownItem.balance,
          price: null,
          value: String(ownPositionValue),
        },
      ]),
    });
    expect(report.safes[0].assets).toHaveLength(2);
  });

  it('fetches one USD, trusted, mainnet snapshot per address across its chains', async () => {
    const address = newAddress();
    givenSafes([
      { chainId: zerionChainId, address },
      { chainId: otherZerionChainId, address },
    ]);
    givenSnapshots({
      [address]: snapshotOf({
        tokens: [
          token(zerionChainId, fiat()),
          token(otherZerionChainId, fiat()),
        ],
      }),
    });

    const report = await service.getNow(authPayload, spaceId);

    expect(
      mockPortfolioRepository.getPortfolioSnapshot,
    ).toHaveBeenCalledExactlyOnceWith({
      address,
      fiatCode: 'USD',
      trusted: true,
      isTestnet: false,
    });
    expect(
      mockAddressBookItemsRepository.findByAddresses,
    ).toHaveBeenCalledExactlyOnceWith({ spaceId, addresses: [address] });
    expect(report.safes.map(({ status }) => status)).toEqual(['ok', 'ok']);
    expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
  });

  it('reads a chain Zerion does not list from the Transaction Service, with the chain native currency', async () => {
    const address = newAddress();
    const chain = chainsById[txServiceChainId];
    const nativeValue = fiat();
    const native = balanceBuilder()
      .with('tokenAddress', null)
      .with('token', null)
      .with('balance', heldBalance())
      .with('fiatBalance', String(nativeValue))
      .with('fiatConversion', String(fiat()))
      .build();
    givenSafes([{ chainId: txServiceChainId, address }]);
    mockBalancesRepository.getBalances.mockResolvedValue([native]);

    const report = await service.getNow(authPayload, spaceId);

    expect(mockBalancesRepository.getBalances).toHaveBeenCalledExactlyOnceWith({
      chain,
      safeAddress: address,
      fiatCode: 'USD',
      trusted: true,
    });
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(report.safes[0]).toEqual({
      chainId: txServiceChainId,
      address,
      name: null,
      status: 'ok',
      fetchedAt: expect.any(String),
      total: String(nativeValue),
      assets: [
        {
          kind: 'token',
          protocol: null,
          positionType: null,
          tokenAddress: null,
          symbol: chain.nativeCurrency.symbol,
          name: chain.nativeCurrency.name,
          decimals: chain.nativeCurrency.decimals,
          logoUri: chain.nativeCurrency.logoUri,
          balance: native.balance,
          price: native.fiatConversion,
          value: native.fiatBalance,
        },
      ],
    });
  });

  it('marks every Zerion row of an address unavailable when its snapshot fails, and keeps the others', async () => {
    const [failing, healthy] = [newAddress(), newAddress()];
    const zerionError = faker.lorem.sentence();
    givenSafes([
      { chainId: zerionChainId, address: failing },
      { chainId: otherZerionChainId, address: failing },
      { chainId: zerionChainId, address: healthy },
    ]);
    givenSnapshots({
      [failing]: new Error(zerionError),
      [healthy]: snapshotOf({ tokens: [token(zerionChainId, fiat())] }),
    });

    const report = await service.getNow(authPayload, spaceId);

    expect(safeOf(report.safes, zerionChainId, failing)).toEqual({
      chainId: zerionChainId,
      address: failing,
      name: null,
      status: 'unavailable',
      fetchedAt: null,
      total: null,
      assets: [],
    });
    expect(safeOf(report.safes, otherZerionChainId, failing)?.status).toBe(
      'unavailable',
    );
    expect(safeOf(report.safes, zerionChainId, healthy)?.status).toBe('ok');
    expect(report.total).toBe(
      safeOf(report.safes, zerionChainId, healthy)?.total,
    );
    expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
    expect(mockLoggingService.warn).toHaveBeenCalledTimes(2);
    expect(mockLoggingService.warn).toHaveBeenCalledWith({
      type: LogType.PortfolioDegradedServe,
      source: 'WorkspaceReportsService',
      spaceId,
      chainId: otherZerionChainId,
      balanceSource: 'unavailable',
      detail: `Portfolio snapshot failed: ${zerionError}`,
    });
  });

  it('marks a row unavailable when its Transaction Service balances fail', async () => {
    const [failing, healthy] = [newAddress(), newAddress()];
    const balancesError = faker.lorem.sentence();
    const value = fiat();
    givenSafes([
      { chainId: txServiceChainId, address: failing },
      { chainId: txServiceChainId, address: healthy },
    ]);
    mockBalancesRepository.getBalances.mockImplementation(({ safeAddress }) =>
      safeAddress === failing
        ? Promise.reject(new Error(balancesError))
        : Promise.resolve([erc20(value)]),
    );

    const report = await service.getNow(authPayload, spaceId);

    expect(safeOf(report.safes, txServiceChainId, failing)?.status).toBe(
      'unavailable',
    );
    expect(safeOf(report.safes, txServiceChainId, healthy)?.total).toBe(
      String(value),
    );
    expect(report.total).toBe(String(value));
    expect(mockLoggingService.warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        chainId: txServiceChainId,
        detail: `Balances failed: ${balancesError}`,
      }),
    );
  });

  it('marks the rows of a chain that cannot be resolved unavailable and drops testnet rows', async () => {
    const unknownChainId = faker.string.numeric({ length: 12 });
    const address = newAddress();
    givenSafes([
      { chainId: unknownChainId, address },
      { chainId: testnetChainId, address },
    ]);

    const report = await service.getNow(authPayload, spaceId);

    expect(report.safes).toEqual([
      {
        chainId: unknownChainId,
        address,
        name: null,
        status: 'unavailable',
        fetchedAt: null,
        total: null,
        assets: [],
      },
    ]);
    expect(report.total).toBeNull();
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
    expect(mockLoggingService.warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        chainId: unknownChainId,
        detail: `Chain could not be resolved: ${chainNotFound}`,
      }),
    );
  });

  it('reads every row from the Transaction Service while Zerion is disabled', async () => {
    fakeConfigurationService.set('features.zerion', false);
    service = buildService();
    const address = newAddress();
    givenSafes([
      { chainId: zerionChainId, address },
      { chainId: txServiceChainId, address },
    ]);
    mockBalancesRepository.getBalances.mockResolvedValue([erc20(fiat())]);

    const report = await service.getNow(authPayload, spaceId);

    expect(mockBalancesRepository.getBalances).toHaveBeenCalledTimes(2);
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(
      mockZerionRepository.getChainIdToNetworkMapping,
    ).not.toHaveBeenCalled();
    expect(report.safes.map(({ status }) => status)).toEqual(['ok', 'ok']);
  });

  it('marks every mainnet row unavailable when the Zerion chain list fails, rather than reading them from the Transaction Service', async () => {
    const [zerionAddress, txServiceAddress] = [newAddress(), newAddress()];
    givenSafes([
      { chainId: zerionChainId, address: zerionAddress },
      { chainId: txServiceChainId, address: txServiceAddress },
    ]);
    mockZerionRepository.getChainIdToNetworkMapping.mockRejectedValue(
      new Error(faker.lorem.sentence()),
    );

    const report = await service.getNow(authPayload, spaceId);

    expect(report.safes).toEqual([
      expect.objectContaining({
        chainId: zerionChainId,
        address: zerionAddress,
        status: 'unavailable',
      }),
      expect.objectContaining({
        chainId: txServiceChainId,
        address: txServiceAddress,
        status: 'unavailable',
      }),
    ]);
    expect(report.total).toBeNull();
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
    for (const chainId of [zerionChainId, txServiceChainId]) {
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.PortfolioDegradedServe,
        source: 'WorkspaceReportsService',
        spaceId,
        chainId,
        balanceSource: 'unavailable',
        detail: 'Zerion chain list unavailable',
      });
    }
  });

  it('leaves unpriced assets out of the totals and subtracts loans', async () => {
    const [zerionAddress, txServiceAddress] = [newAddress(), newAddress()];
    const [tokenValue, loanValue, erc20Value] = [fiat(), fiat(), fiat()];
    givenSafes([
      { chainId: zerionChainId, address: zerionAddress },
      { chainId: txServiceChainId, address: txServiceAddress },
    ]);
    givenSnapshots({
      [zerionAddress]: snapshotOf({
        tokens: [token(zerionChainId, tokenValue), token(zerionChainId, null)],
        positions: [position(zerionChainId, -loanValue, 'loan')],
      }),
    });
    mockBalancesRepository.getBalances.mockResolvedValue([
      erc20(erc20Value),
      erc20(null),
    ]);

    const report = await service.getNow(authPayload, spaceId);

    const zerionSafe = safeOf(report.safes, zerionChainId, zerionAddress);
    const txServiceSafe = safeOf(
      report.safes,
      txServiceChainId,
      txServiceAddress,
    );
    expect(zerionSafe?.total).toBe(String(tokenValue - loanValue));
    expect(zerionSafe?.assets).toContainEqual(
      expect.objectContaining({
        kind: 'position',
        positionType: 'loan',
        value: String(-loanValue),
      }),
    );
    expect(zerionSafe?.assets.at(-1)).toMatchObject({
      price: null,
      value: null,
    });
    expect(txServiceSafe?.total).toBe(String(erc20Value));
    expect(txServiceSafe?.assets.at(-1)).toMatchObject({
      price: null,
      value: null,
    });
    expect(report.total).toBe(String(tokenValue - loanValue + erc20Value));
  });

  it('gives no total, rather than 0, to a Safe whose assets are all unpriced', async () => {
    const address = newAddress();
    givenSafes([{ chainId: txServiceChainId, address }]);
    mockBalancesRepository.getBalances.mockResolvedValue([erc20(null)]);

    const report = await service.getNow(authPayload, spaceId);

    expect(report.safes).toEqual([
      expect.objectContaining({ status: 'ok', total: null }),
    ]);
    expect(report.total).toBeNull();
  });

  it('counts an empty Safe as 0, leaving its zero native balance out', async () => {
    const address = newAddress();
    givenSafes([{ chainId: txServiceChainId, address }]);
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder()
        .with('tokenAddress', null)
        .with('token', null)
        .with('balance', '0')
        .with('fiatBalance', null)
        .with('fiatConversion', String(fiat()))
        .build(),
    ]);

    const report = await service.getNow(authPayload, spaceId);

    expect(report.safes).toEqual([
      expect.objectContaining({ status: 'ok', total: '0', assets: [] }),
    ]);
    expect(report.total).toBe('0');
  });

  it('names each row from the address book entry for its address and chain, else for its address on any chain', async () => {
    const [named, otherChain, unnamed] = [
      newAddress(),
      newAddress(),
      newAddress(),
    ];
    const namedItem = addressBookItemBuilder()
      .with('address', named)
      .with('chainIds', [zerionChainId])
      .build();
    const namedOnChainItem = addressBookItemBuilder()
      .with('address', named)
      .with('chainIds', [txServiceChainId])
      .build();
    const otherChainItem = addressBookItemBuilder()
      .with('address', otherChain)
      .with('chainIds', [zerionChainId])
      .build();
    givenSafes([
      { chainId: txServiceChainId, address: named },
      { chainId: txServiceChainId, address: otherChain },
      { chainId: txServiceChainId, address: unnamed },
    ]);
    mockAddressBookItemsRepository.findByAddresses.mockResolvedValue([
      namedItem,
      // Stored lowercased; matched case-insensitively anyway.
      { ...namedOnChainItem, address: named.toLowerCase() as Address },
      otherChainItem,
    ]);
    mockBalancesRepository.getBalances.mockResolvedValue([]);

    const report = await service.getNow(authPayload, spaceId);

    expect(safeOf(report.safes, txServiceChainId, named)?.name).toBe(
      namedOnChainItem.name,
    );
    expect(safeOf(report.safes, txServiceChainId, otherChain)?.name).toBe(
      otherChainItem.name,
    );
    expect(safeOf(report.safes, txServiceChainId, unnamed)?.name).toBe(null);
  });

  it('sorts Safes by total, then unpriced, then unavailable, and assets by value, unpriced last', async () => {
    const [small, large, unpriced, failing] = [
      newAddress(),
      newAddress(),
      newAddress(),
      newAddress(),
    ];
    const [lowValue, highValue] = [
      faker.number.int({ min: 1, max: 999 }),
      faker.number.int({ min: 1_000, max: 1_000_000 }),
    ];
    givenSafes([
      { chainId: txServiceChainId, address: failing },
      { chainId: txServiceChainId, address: unpriced },
      { chainId: txServiceChainId, address: small },
      { chainId: txServiceChainId, address: large },
    ]);
    mockBalancesRepository.getBalances.mockImplementation(({ safeAddress }) => {
      if (safeAddress === failing) {
        return Promise.reject(new Error(faker.lorem.sentence()));
      }
      if (safeAddress === unpriced) {
        return Promise.resolve([erc20(null)]);
      }
      if (safeAddress === small) {
        return Promise.resolve([erc20(lowValue)]);
      }
      return Promise.resolve([erc20(null), erc20(lowValue), erc20(highValue)]);
    });

    const report = await service.getNow(authPayload, spaceId);

    expect(
      report.safes.map(({ address, status, total }) => ({
        address,
        status,
        total,
      })),
    ).toEqual([
      { address: large, status: 'ok', total: String(lowValue + highValue) },
      { address: small, status: 'ok', total: String(lowValue) },
      { address: unpriced, status: 'ok', total: null },
      { address: failing, status: 'unavailable', total: null },
    ]);
    expect(report.safes[0].assets.map(({ value }) => value)).toEqual([
      String(highValue),
      String(lowValue),
      null,
    ]);
  });
});
