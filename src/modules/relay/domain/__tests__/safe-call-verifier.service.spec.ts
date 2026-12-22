// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  type Address,
  createPublicClient,
  custom,
  encodeFunctionData,
  getAddress,
  type Hex,
  RpcRequestError,
  toHex,
} from 'viem';
import type { MockedObject } from 'vitest';
import safeAbi from '#/abis/safe/v1.4.1/Safe.abi';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import type { ILoggingService } from '#/logging/logging.interface';
import { FakeBlockchainApiManager } from '#/modules/blockchain/datasources/__tests__/fake.blockchain-api.manager';
import { RelaySimulationFailedError } from '#/modules/relay/domain/errors/relay-simulation-failed.error';
import { RelayVerificationUnavailableError } from '#/modules/relay/domain/errors/relay-verification-unavailable.error';
import type { RelayTransactionHelper } from '#/modules/relay/domain/relay-transaction-helper';
import { SafeCallVerifier } from '#/modules/relay/domain/safe-call-verifier.service';

const mockLoggingService = {
  warn: vi.fn(),
} as unknown as MockedObject<ILoggingService>;

const mockRelayTransactionHelper = {
  isMultiSend: vi.fn(),
} as unknown as MockedObject<RelayTransactionHelper>;

const nonceCall = encodeFunctionData({ abi: safeAbi, functionName: 'nonce' });

function fakeHex(): Hex {
  return faker.string.hexadecimal({ length: 64 }) as Hex;
}

describe('SafeCallVerifier', () => {
  const ethCall = vi.fn();
  let blockchainApiManager: FakeBlockchainApiManager;
  let target: SafeCallVerifier;
  let args: {
    chainId: string;
    safe: Address;
    to: Address;
    data: Hex;
    safeTxHash: Hex;
  };
  let nonce: bigint;

  function rpcError(code: number, message: string): RpcRequestError {
    return new RpcRequestError({
      body: { method: 'eth_call' },
      error: { code, message },
      url: faker.internet.url(),
    });
  }

  function createTarget(timeoutMs: number): SafeCallVerifier {
    const configurationService = new FakeConfigurationService();
    configurationService.set(
      'relay.sponsorship.verificationTimeoutMs',
      timeoutMs,
    );
    return new SafeCallVerifier(
      configurationService,
      blockchainApiManager,
      mockLoggingService,
      mockRelayTransactionHelper,
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    mockRelayTransactionHelper.isMultiSend.mockReturnValue(false);
    nonce = faker.number.bigInt();
    blockchainApiManager = new FakeBlockchainApiManager();
    blockchainApiManager.getUncachedApi.mockResolvedValue(
      createPublicClient({
        transport: custom(
          {
            request: ({ params: [{ to, data }] }) =>
              data === nonceCall && to === args.safe
                ? Promise.resolve(toHex(nonce, { size: 32 }))
                : ethCall({ to, data }),
          },
          { retryCount: 0 },
        ),
      }),
    );
    target = createTarget(faker.number.int({ min: 5_000, max: 10_000 }));
    args = {
      chainId: faker.string.numeric(),
      safe: getAddress(faker.finance.ethereumAddress()),
      to: getAddress(faker.finance.ethereumAddress()),
      data: fakeHex(),
      safeTxHash: fakeHex(),
    };
  });

  it("returns the Safe's nonce for a call that succeeds without a sender on the uncached RPC", async () => {
    ethCall.mockResolvedValue(fakeHex());

    await expect(target.verify(args)).resolves.toEqual({
      safe: args.safe,
      nonce,
    });

    expect(blockchainApiManager.getUncachedApi).toHaveBeenCalledWith({
      chainId: args.chainId,
    });
    expect(ethCall).toHaveBeenCalledExactlyOnceWith({
      to: args.to,
      data: args.data,
    });
  });

  it('accepts a MultiSend that returns nothing', async () => {
    mockRelayTransactionHelper.isMultiSend.mockReturnValue(true);
    ethCall.mockResolvedValue('0x');

    await expect(target.verify(args)).resolves.toEqual({
      safe: args.safe,
      nonce,
    });
  });

  it('accepts a call that returns nothing from a Delay Modifier', async () => {
    ethCall.mockImplementation(({ data }) =>
      Promise.resolve(data === args.data ? '0x' : fakeHex()),
    );

    await expect(target.verify(args)).resolves.toEqual({
      safe: args.safe,
      nonce,
    });
  });

  it('denies a call that any other module ignores', async () => {
    ethCall.mockResolvedValue('0x');

    await expect(target.verify(args)).rejects.toThrow(
      new RelaySimulationFailedError(args.safeTxHash, 'Call has no effect'),
    );
  });

  it('denies a call that reverts, with its reason', async () => {
    ethCall.mockRejectedValue(rpcError(3, 'execution reverted: GS026'));

    await expect(target.verify(args)).rejects.toThrow(
      new RelaySimulationFailedError(
        args.safeTxHash,
        'Execution reverted with reason: GS026.',
      ),
    );
  });

  it('denies a call it cannot verify, logging neither the RPC URL nor the calldata', async () => {
    ethCall.mockRejectedValue(rpcError(-32_005, faker.lorem.sentence()));

    await expect(target.verify(args)).rejects.toThrow(
      new RelayVerificationUnavailableError(),
    );

    expect(mockLoggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.TxRelayEligibility,
      message: `sponsored relay denied for ${args.to} on chain ${args.chainId}: CallExecutionError`,
    });
  });

  it('gives up when the chain does not answer in time', async () => {
    target = createTarget(1);
    ethCall.mockReturnValue(new Promise(() => {}));

    await expect(target.verify(args)).rejects.toThrow(
      new RelayVerificationUnavailableError(),
    );
  });
});
