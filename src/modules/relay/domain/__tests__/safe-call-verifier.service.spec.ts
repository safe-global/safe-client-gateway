// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  type Address,
  createPublicClient,
  custom,
  encodeFunctionData,
  getAddress,
  type Hex,
  HttpRequestError,
  RpcRequestError,
  toHex,
} from 'viem';
import type { MockedObject } from 'vitest';
import safeAbi from '#/abis/safe/v1.4.1/Safe.abi';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import type { ILoggingService } from '#/logging/logging.interface';
import { FakeBlockchainApiManager } from '#/modules/blockchain/datasources/__tests__/fake.blockchain-api.manager';
import { DelayModifierAbi } from '#/modules/relay/domain/contracts/decoders/delay-modifier-decoder.helper';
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
const cooldownCall = encodeFunctionData({
  abi: DelayModifierAbi,
  functionName: 'txCooldown',
});
const succeeded = toHex(true, { size: 32 });
const failed = toHex(false, { size: 32 });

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
            request: ({ params: [{ to, data, from }] }) =>
              data === nonceCall && to === args.safe
                ? Promise.resolve(toHex(nonce, { size: 32 }))
                : ethCall({ to, data, from }),
          },
          { retryCount: 0 },
        ),
      }),
    );
    target = createTarget(faker.number.int({ min: 5_000, max: 10_000 }));
    const safe = getAddress(faker.finance.ethereumAddress());
    args = {
      chainId: faker.string.numeric(),
      safe,
      to: safe,
      data: fakeHex(),
      safeTxHash: fakeHex(),
    };
  });

  it("returns the Safe's nonce for a call that succeeds without a sender on the uncached RPC", async () => {
    ethCall.mockResolvedValue(succeeded);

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
      from: undefined,
    });
  });

  it('denies a Safe transaction that fails without a revert', async () => {
    ethCall.mockResolvedValue(failed);

    await expect(target.verify(args)).rejects.toThrow(
      new RelaySimulationFailedError(args.safeTxHash, 'Safe transaction fails'),
    );
  });

  it('accepts a MultiSend that returns nothing', async () => {
    args.to = getAddress(faker.finance.ethereumAddress());
    mockRelayTransactionHelper.isMultiSend.mockReturnValue(true);
    ethCall.mockResolvedValue('0x');

    await expect(target.verify(args)).resolves.toEqual({
      safe: args.safe,
      nonce,
    });
  });

  describe('a recovery', () => {
    beforeEach(() => {
      args.to = getAddress(faker.finance.ethereumAddress());
    });

    it("is accepted without the Safe's nonce when the module returns true", async () => {
      ethCall.mockResolvedValue(succeeded);

      await expect(target.verify(args)).resolves.toEqual({
        safe: args.safe,
        nonce: null,
      });
    });

    it('is accepted when a Delay Modifier returns nothing', async () => {
      ethCall.mockImplementation(({ to, data }) =>
        Promise.resolve(
          to === args.to && data === cooldownCall ? fakeHex() : '0x',
        ),
      );

      await expect(target.verify(args)).resolves.toEqual({
        safe: args.safe,
        nonce: null,
      });

      expect(ethCall).toHaveBeenCalledTimes(2);
      expect(ethCall).toHaveBeenLastCalledWith({
        to: args.to,
        data: cooldownCall,
        from: undefined,
      });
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

  it('shortens a long revert reason in the log', async () => {
    const reason = faker.string.alpha(1_000);
    ethCall.mockRejectedValue(rpcError(3, `execution reverted: ${reason}`));

    await expect(target.verify(args)).rejects.toThrow(
      RelaySimulationFailedError,
    );

    const [{ message }] = mockLoggingService.warn.mock.calls[0] as [
      { message: string },
    ];
    expect(message).toContain('Execution reverted with reason: ');
    expect(message).not.toContain(reason);
  });

  it("logs the status of the RPC's response", async () => {
    const status = faker.internet.httpStatusCode({
      types: ['clientError', 'serverError'],
    });
    ethCall.mockRejectedValue(
      new HttpRequestError({ status, url: faker.internet.url() }),
    );

    await expect(target.verify(args)).rejects.toThrow(
      new RelayVerificationUnavailableError(),
    );

    expect(mockLoggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.TxRelayEligibility,
      message: `sponsored relay denied for ${args.to} on chain ${args.chainId}: CallExecutionError, cause HttpRequestError, status ${status}`,
    });
  });

  it('denies a call it cannot verify, logging neither the RPC URL nor the calldata', async () => {
    ethCall.mockRejectedValue(rpcError(-32_005, faker.lorem.sentence()));

    await expect(target.verify(args)).rejects.toThrow(
      new RelayVerificationUnavailableError(),
    );

    expect(mockLoggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.TxRelayEligibility,
      message: `sponsored relay denied for ${args.to} on chain ${args.chainId}: CallExecutionError, cause RpcRequestError, status none`,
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
