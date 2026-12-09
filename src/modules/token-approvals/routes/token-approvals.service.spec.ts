// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { type Address, getAddress, maxUint256 } from 'viem';
import type { MockedObject } from 'vitest';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { tokenAllowanceBuilder } from '#/modules/token-approvals/domain/entities/__tests__/token-allowance.builder';
import { walletApprovalBuilder } from '#/modules/token-approvals/domain/entities/__tests__/wallet-approval.builder';
import { walletApprovalsBuilder } from '#/modules/token-approvals/domain/entities/__tests__/wallet-approvals.builder';
import type { TokenAllowance } from '#/modules/token-approvals/domain/entities/token-allowance.entity';
import type { WalletApproval } from '#/modules/token-approvals/domain/entities/wallet-approval.entity';
import type { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';
import { TokenApprovalsService } from '#/modules/token-approvals/routes/token-approvals.service';

const mockTokenApprovalsRepository = vi.mocked({
  isSupportedChain: vi.fn(),
  getApprovals: vi.fn(),
  getAllowances: vi.fn(),
  clearApprovals: vi.fn(),
} as MockedObject<ITokenApprovalsRepository>);

const mockSafeRepository = vi.mocked({
  isSafe: vi.fn(),
} as MockedObject<ISafeRepository>);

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
  let target: TokenApprovalsService;

  beforeEach(() => {
    safeAddress = getAddress(faker.finance.ethereumAddress());
    mockTokenApprovalsRepository.isSupportedChain.mockReturnValue(true);
    mockSafeRepository.isSafe.mockResolvedValue(true);
    target = new TokenApprovalsService(
      mockTokenApprovalsRepository,
      mockSafeRepository,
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
              entity: approval.spender.entity,
              addressLabel: approval.spender.address_label,
              entityLogoUri: approval.spender.entity_logo,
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

  it('should return the address label of a spender with no entity', async () => {
    const approval = walletApprovalBuilder().build();
    approval.spender.entity = null;
    approval.spender.entity_logo = null;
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

    expect(actual.results[0].spender).toEqual({
      address: approval.spender.address,
      entity: null,
      addressLabel: approval.spender.address_label,
      entityLogoUri: null,
    });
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
});
