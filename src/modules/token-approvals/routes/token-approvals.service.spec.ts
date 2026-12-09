// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { type Address, getAddress, maxUint256 } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { tokenAllowanceBuilder } from '#/modules/token-approvals/domain/entities/__tests__/token-allowance.builder';
import { walletApprovalBuilder } from '#/modules/token-approvals/domain/entities/__tests__/wallet-approval.builder';
import { walletApprovalsBuilder } from '#/modules/token-approvals/domain/entities/__tests__/wallet-approvals.builder';
import type { TokenAllowance } from '#/modules/token-approvals/domain/entities/token-allowance.entity';
import type { WalletApproval } from '#/modules/token-approvals/domain/entities/wallet-approval.entity';
import type { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';
import { TokenApprovalsService } from '#/modules/token-approvals/routes/token-approvals.service';
import { erc20TokenBuilder } from '#/modules/tokens/domain/__tests__/token.builder';
import type { ITokenRepository } from '#/modules/tokens/domain/token.repository.interface';

const mockTokenApprovalsRepository = vi.mocked({
  isSupportedChain: vi.fn(),
  getApprovals: vi.fn(),
  getAllowances: vi.fn(),
  clearApprovals: vi.fn(),
} as MockedObject<ITokenApprovalsRepository>);

const mockSafeRepository = vi.mocked({
  isSafe: vi.fn(),
} as MockedObject<ISafeRepository>);

const mockTokenRepository = vi.mocked({
  getToken: vi.fn(),
} as MockedObject<ITokenRepository>);

const mockLoggingService = vi.mocked({
  warn: vi.fn(),
} as MockedObject<ILoggingService>);

function allowanceFor(
  approval: WalletApproval,
  allowance: bigint | null,
): TokenAllowance {
  return tokenAllowanceBuilder()
    .with('token', approval.token.address)
    .with('spender', approval.spender.address)
    .with('allowance', allowance)
    .build();
}

describe('TokenApprovalsService', () => {
  const chainId = faker.string.numeric();
  let safeAddress: Address;
  let logoBatchSize: number;
  let target: TokenApprovalsService;

  beforeEach(() => {
    safeAddress = getAddress(faker.finance.ethereumAddress());
    logoBatchSize = faker.number.int({ min: 1, max: 5 });
    const fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('tokenApprovals.logoBatchSize', logoBatchSize);
    mockTokenApprovalsRepository.isSupportedChain.mockReturnValue(true);
    mockSafeRepository.isSafe.mockResolvedValue(true);
    mockTokenRepository.getToken.mockRejectedValue(
      new DataSourceError('Not found', 404),
    );
    target = new TokenApprovalsService(
      mockTokenApprovalsRepository,
      mockSafeRepository,
      mockTokenRepository,
      mockLoggingService,
      fakeConfigurationService,
    );
  });

  it('should reject an unsupported chain before any upstream call', async () => {
    mockTokenApprovalsRepository.isSupportedChain.mockReturnValue(false);

    await expect(
      target.getTokenApprovals({ chainId, safeAddress }),
    ).rejects.toThrow(
      new HttpExceptionNoLog(
        `Token approvals are not supported on chain ${chainId}`,
        400,
      ),
    );
    expect(mockSafeRepository.isSafe).not.toHaveBeenCalled();
    expect(mockTokenApprovalsRepository.getApprovals).not.toHaveBeenCalled();
  });

  it('should not call the provider for an address that is not a Safe', async () => {
    mockSafeRepository.isSafe.mockResolvedValue(false);

    await expect(
      target.getTokenApprovals({ chainId, safeAddress }),
    ).rejects.toThrow(new HttpExceptionNoLog('Safe not found', 404));
    expect(mockSafeRepository.isSafe).toHaveBeenCalledWith({
      chainId,
      address: safeAddress,
    });
    expect(mockTokenApprovalsRepository.getApprovals).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'should return every approval with a current non-zero allowance, complete only when every approval page was read (%s)',
    async (isComplete) => {
      const approval = walletApprovalBuilder().build();
      const allowance = allowanceFor(
        approval,
        faker.number.bigInt({ min: 1n }),
      );
      mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
        walletApprovalsBuilder()
          .with('approvals', [approval])
          .with('isComplete', isComplete)
          .build(),
      );
      mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
        allowances: [allowance],
        isComplete: true,
      });

      const actual = await target.getTokenApprovals({ chainId, safeAddress });

      expect(actual).toEqual({
        results: [
          {
            token: {
              address: approval.token.address,
              name: approval.token.name,
              symbol: approval.token.symbol,
              decimals: allowance.decimals,
              logoUri: approval.token.logo,
              possibleSpam: approval.token.possible_spam,
            },
            spender: {
              address: approval.spender.address,
              name: approval.spender.entity,
            },
            allowance: allowance.allowance?.toString(),
          },
        ],
        isComplete,
      });
      expect(mockTokenApprovalsRepository.getAllowances).toHaveBeenCalledWith({
        chainId,
        owner: safeAddress,
        pairs: [
          { token: approval.token.address, spender: approval.spender.address },
        ],
      });
    },
  );

  it('should name the spender by its address label when there is no entity', async () => {
    const approval = walletApprovalBuilder().build();
    approval.spender.entity = null;
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', [approval])
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [allowanceFor(approval, faker.number.bigInt({ min: 1n }))],
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results[0].spender.name).toBe(approval.spender.address_label);
  });

  it('should drop revoked, spent and unreadable allowances', async () => {
    const approvals = faker.helpers.multiple(
      () => walletApprovalBuilder().build(),
      { count: 3 },
    );
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', approvals)
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [
        allowanceFor(approvals[0], BigInt(0)),
        allowanceFor(approvals[1], null),
        allowanceFor(approvals[2], faker.number.bigInt({ min: 1n })),
      ],
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results).toHaveLength(1);
    expect(actual.results[0].token.address).toBe(approvals[2].token.address);
    expect(actual.isComplete).toBe(true);
  });

  it('should read each token and spender pair once', async () => {
    const approval = walletApprovalBuilder().build();
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', [approval, structuredClone(approval)])
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [allowanceFor(approval, faker.number.bigInt({ min: 1n }))],
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results).toHaveLength(1);
    expect(mockTokenApprovalsRepository.getAllowances).toHaveBeenCalledWith(
      expect.objectContaining({
        pairs: [
          { token: approval.token.address, spender: approval.spender.address },
        ],
      }),
    );
  });

  it('should keep a token approved to several spenders and a spender approved for several tokens', async () => {
    const shared = walletApprovalBuilder().build();
    const sameTokenOtherSpender = walletApprovalBuilder().build();
    sameTokenOtherSpender.token = structuredClone(shared.token);
    const sameSpenderOtherToken = walletApprovalBuilder().build();
    sameSpenderOtherToken.spender = structuredClone(shared.spender);
    const approvals = [shared, sameTokenOtherSpender, sameSpenderOtherToken];
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', approvals)
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: approvals.map((approval) =>
        allowanceFor(approval, faker.number.bigInt({ min: 1n })),
      ),
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(
      actual.results.map(({ token, spender }) => [
        token.address,
        spender.address,
      ]),
    ).toEqual(
      approvals.map(({ token, spender }) => [token.address, spender.address]),
    );
    expect(mockTokenApprovalsRepository.getAllowances).toHaveBeenCalledWith(
      expect.objectContaining({
        pairs: approvals.map(({ token, spender }) => ({
          token: token.address,
          spender: spender.address,
        })),
      }),
    );
  });

  it('should pair each allowance with its approval by token and spender, not by position', async () => {
    const approvals = faker.helpers.multiple(
      () => walletApprovalBuilder().build(),
      { count: 2 },
    );
    const revoked = allowanceFor(approvals[0], BigInt(0));
    const open = allowanceFor(approvals[1], faker.number.bigInt({ min: 1n }));
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', approvals)
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [open, revoked],
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results).toHaveLength(1);
    expect(actual.results[0].token.address).toBe(approvals[1].token.address);
    expect(actual.results[0].allowance).toBe(open.allowance?.toString());
    expect(actual.results[0].token.decimals).toBe(open.decimals);
  });

  it.each([true, false])(
    'should not read allowances when there are no approvals (complete: %s)',
    async (isComplete) => {
      mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
        walletApprovalsBuilder()
          .with('approvals', [])
          .with('isComplete', isComplete)
          .build(),
      );

      const actual = await target.getTokenApprovals({ chainId, safeAddress });

      expect(actual).toEqual({ results: [], isComplete });
      expect(mockTokenApprovalsRepository.getAllowances).not.toHaveBeenCalled();
    },
  );

  it('should return an empty, incomplete result when allowances cannot be read', async () => {
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', [walletApprovalBuilder().build()])
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [],
      isComplete: false,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual).toEqual({ results: [], isComplete: false });
  });

  it('should return a maximum (unlimited) allowance in full', async () => {
    const approval = walletApprovalBuilder().build();
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', [approval])
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [allowanceFor(approval, maxUint256)],
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results).toEqual([
      expect.objectContaining({ allowance: maxUint256.toString() }),
    ]);
  });

  it('should show the Transaction Service logo of a known token', async () => {
    const approval = walletApprovalBuilder().build();
    const token = erc20TokenBuilder()
      .with('address', approval.token.address)
      .build();
    mockTokenRepository.getToken.mockResolvedValue(token);
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', [approval])
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [allowanceFor(approval, faker.number.bigInt({ min: 1n }))],
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results[0].token.logoUri).toBe(token.logoUri);
    expect(mockTokenRepository.getToken).toHaveBeenCalledWith({
      chainId,
      address: approval.token.address,
    });
  });

  it('should look each token up once when it is approved to several spenders', async () => {
    const approval = walletApprovalBuilder().build();
    const otherSpender = walletApprovalBuilder()
      .with('token', approval.token)
      .build();
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', [approval, otherSpender])
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [],
      isComplete: true,
    });

    await target.getTokenApprovals({ chainId, safeAddress });

    expect(mockTokenRepository.getToken).toHaveBeenCalledTimes(1);
  });

  it('should keep at most the configured number of token lookups in flight', async () => {
    const approvals = faker.helpers.multiple(
      () => walletApprovalBuilder().build(),
      { count: logoBatchSize * 2 + 1 },
    );
    let inFlight = 0;
    let maxInFlight = 0;
    mockTokenRepository.getToken.mockImplementation(async ({ address }) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight--;
      return erc20TokenBuilder().with('address', address).build();
    });
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', approvals)
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: approvals.map((approval) =>
        allowanceFor(approval, faker.number.bigInt({ min: 1n })),
      ),
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results).toHaveLength(approvals.length);
    expect(mockTokenRepository.getToken).toHaveBeenCalledTimes(
      approvals.length,
    );
    expect(maxInFlight).toBe(logoBatchSize);
  });

  it('should fall back to the provider logo when the token lookup fails', async () => {
    const approval = walletApprovalBuilder().build();
    mockTokenRepository.getToken.mockRejectedValue(
      new DataSourceError('Service unavailable', 503),
    );
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', [approval])
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [allowanceFor(approval, faker.number.bigInt({ min: 1n }))],
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results[0].token.logoUri).toBe(approval.token.logo);
    expect(mockLoggingService.warn).toHaveBeenCalledWith({
      type: LogType.TokenApprovalsDegradedServe,
      message: 'Token logo lookup failed, using the provider logo',
      chainId,
      tokenAddress: approval.token.address,
      error: 'Service unavailable',
    });
  });

  it('should fall back to the provider logo without a log when the token is unknown', async () => {
    const approval = walletApprovalBuilder().build();
    mockTokenApprovalsRepository.getApprovals.mockResolvedValue(
      walletApprovalsBuilder()
        .with('approvals', [approval])
        .with('isComplete', true)
        .build(),
    );
    mockTokenApprovalsRepository.getAllowances.mockResolvedValue({
      allowances: [allowanceFor(approval, faker.number.bigInt({ min: 1n }))],
      isComplete: true,
    });

    const actual = await target.getTokenApprovals({ chainId, safeAddress });

    expect(actual.results[0].token.logoUri).toBe(approval.token.logo);
    expect(mockLoggingService.warn).not.toHaveBeenCalled();
  });
});
