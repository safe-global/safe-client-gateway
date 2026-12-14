// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { Address, Hash, Hex } from 'viem';
import { getAddress } from 'viem';
import type { Mocked } from 'vitest';
import type { IBridgeRepository } from '#/modules/bridge/domain/bridge.repository.interface';
import type { LiFiDecoder } from '#/modules/bridge/domain/contracts/decoders/lifi-decoder.helper';
import { successStatusDataBuilder } from '#/modules/bridge/domain/entities/__tests__/bridge-status.builder';
import type { BridgeStatus } from '#/modules/bridge/domain/entities/bridge-status.entity';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type { ITokenRepository } from '#/modules/tokens/domain/token.repository.interface';
import { SwapTransactionInfo } from '#/modules/transactions/routes/entities/bridge/bridge-info.entity';
import { TokenInfo } from '#/modules/transactions/routes/entities/swaps/token-info.entity';
import type { AddressLookups } from '#/routes/common/address-info/address-lookups';
import { BridgeTransactionMapper } from './bridge-transaction.mapper';

describe('BridgeTransactionMapper (Unit)', () => {
  let mapper: BridgeTransactionMapper;
  let liFiDecoder: Mocked<LiFiDecoder>;
  let tokenRepository: Mocked<ITokenRepository>;
  let addressLookups: Mocked<AddressLookups>;
  let bridgeRepository: Mocked<IBridgeRepository>;
  let chainsRepository: Mocked<IChainsRepository>;

  beforeEach(() => {
    liFiDecoder = {
      isBridge: vi.fn(),
      isSwap: vi.fn(),
      isSwapAndBridge: vi.fn(),
      decodeSwap: vi.fn(),
      decodeBridgeAndMaybeSwap: vi.fn(),
    } as unknown as Mocked<LiFiDecoder>;

    tokenRepository = {
      getToken: vi.fn(),
      getTokens: vi.fn(),
    } as unknown as Mocked<ITokenRepository>;

    addressLookups = {
      getOrDefault: vi.fn(),
      forChain: vi.fn().mockReturnThis(),
    } as unknown as Mocked<AddressLookups>;

    bridgeRepository = {
      getDiamondAddress: vi.fn(),
      getStatus: vi.fn(),
      getQuote: vi.fn(),
      getRoutes: vi.fn(),
    } as unknown as Mocked<IBridgeRepository>;

    chainsRepository = {
      getChain: vi.fn(),
    } as unknown as Mocked<IChainsRepository>;

    mapper = new BridgeTransactionMapper(
      liFiDecoder,
      tokenRepository,
      bridgeRepository,
      chainsRepository,
    );
  });

  describe('mapSwap', () => {
    it.each([false, true])(
      'maps the swap recipient (executed: %s)',
      async (executed) => {
        const data = faker.string.hexadecimal({ length: 40 }) as Hex;
        const decoded = {
          transactionId: faker.string.hexadecimal({
            length: 64,
          }) as Hex,
          toAddress: faker.string.hexadecimal({ length: 40 }) as Address,
          fromToken: faker.string.hexadecimal({ length: 40 }) as Address,
          toToken: faker.string.hexadecimal({ length: 40 }) as Address,
          fromAmount: BigInt(1000000),
          toAmount: BigInt(1000000),
          fees: {
            tokenAddress: faker.finance.ethereumAddress() as Address,
            integratorFee: BigInt(100),
            lifiFee: BigInt(200),
            integratorAddress: faker.finance.ethereumAddress() as Address,
          },
        };
        liFiDecoder.decodeSwap.mockReturnValue(decoded);

        const status = successStatusDataBuilder()
          .with('transactionId', decoded.transactionId)
          .build();
        bridgeRepository.getStatus.mockResolvedValue(status);

        addressLookups.getOrDefault.mockImplementation(async (value) => ({
          value,
          name: null,
          logoUri: null,
        }));
        const result = await mapper.mapSwap({
          addressLookups,
          data,
          chainId: faker.string.numeric(),
          executionDate: executed ? new Date() : null,
          safeAddress: faker.finance.ethereumAddress() as Address,
        });

        expect(bridgeRepository.getStatus).toHaveBeenCalledTimes(
          executed ? 1 : 0,
        );
        expect(addressLookups.getOrDefault).toHaveBeenCalledWith(
          executed ? status.toAddress : decoded.toAddress,
          ['CONTRACT'],
        );
        expect(result.recipient.value).toBe(
          executed ? status.toAddress : decoded.toAddress,
        );
        expect(result).toBeInstanceOf(SwapTransactionInfo);
        expect(liFiDecoder.decodeSwap).toHaveBeenCalledWith(data);
      },
    );
  });

  describe('mapSwapAndBridge', () => {
    const chainId = faker.string.numeric();
    const data = faker.string.hexadecimal({ length: 40 }) as Hex;
    const safeAddress = faker.string.hexadecimal({
      length: 40,
    }) as Address;
    const fromToken = faker.string.hexadecimal({ length: 40 }) as Address;
    const toAddress = faker.string.hexadecimal({ length: 40 }) as Address;
    const toChain = BigInt(faker.number.int());

    it('should map a queued bridge transaction', async () => {
      const decoded = {
        transactionId: faker.string.hexadecimal({
          length: 64,
        }) as Hex,
        fromToken,
        toAddress,
        toChain,
        fromAmount: BigInt(1000000),
        toToken: faker.string.hexadecimal({ length: 40 }) as Address,
        minAmount: BigInt(1000000),
        fees: {
          tokenAddress: faker.string.hexadecimal({
            length: 40,
          }) as Address,
          integratorFee: BigInt(100),
          lifiFee: BigInt(200),
          integratorAddress: faker.string.hexadecimal({
            length: 40,
          }) as Address,
        },
        bridge: 'lifi',
      };
      liFiDecoder.decodeBridgeAndMaybeSwap.mockReturnValue(decoded);

      const tokenInfo = {
        address: fromToken,
        decimals: 18,
        logoUri: faker.image.url(),
        name: 'Test Token',
        symbol: 'TEST',
        trusted: true,
        type: 'ERC20' as const,
      };
      tokenRepository.getToken.mockResolvedValue(tokenInfo);

      const addressInfo = {
        value: toAddress,
        name: 'Test Address',
        logoUri: faker.image.url(),
      };
      addressLookups.getOrDefault.mockResolvedValue(addressInfo);

      const result = await mapper.mapSwapAndBridge({
        addressLookups,
        chainId,
        data,
        executionDate: null,
        safeAddress,
      });

      expect(addressLookups.forChain).toHaveBeenCalledWith(toChain.toString());
      expect(bridgeRepository.getStatus).toHaveBeenCalledTimes(0);
      expect(addressLookups.getOrDefault).toHaveBeenCalledWith(toAddress, [
        'CONTRACT',
      ]);
      expect(result).toEqual({
        fees: {
          integratorFee: decoded.fees.integratorFee.toString(),
          lifiFee: decoded.fees.lifiFee.toString(),
          tokenAddress: decoded.fees.tokenAddress,
        },
        fromToken: new TokenInfo(tokenInfo),
        humanDescription: null,
        recipient: addressInfo,
        fromAmount: decoded.fromAmount.toString(),
        toChain: decoded.toChain.toString(),
        status: 'AWAITING_EXECUTION',
        substatus: 'AWAITING_EXECUTION',
        toAmount: null,
        toToken: null,
        explorerUrl: null,
        type: 'SwapAndBridge',
      });
    });

    it('should map a historical bridge transaction with DONE status', async () => {
      const executionDate = new Date();
      const decoded = {
        transactionId: faker.string.hexadecimal({
          length: 64,
        }) as Hex,
        fromToken,
        toAddress,
        toChain,
        fromAmount: BigInt(1000000),
        toToken: faker.string.hexadecimal({ length: 40 }) as Address,
        minAmount: BigInt(1000000),
        fees: {
          tokenAddress: faker.string.hexadecimal({
            length: 40,
          }) as Address,
          integratorFee: BigInt(100),
          lifiFee: BigInt(200),
          integratorAddress: faker.string.hexadecimal({
            length: 40,
          }) as Address,
        },
        bridge: 'lifi',
      };
      liFiDecoder.decodeBridgeAndMaybeSwap.mockReturnValue(decoded);

      const tokenInfo = {
        address: fromToken,
        decimals: 18,
        logoUri: faker.image.url(),
        name: 'Test Token',
        symbol: 'TEST',
        trusted: true,
        type: 'ERC20' as const,
      };
      tokenRepository.getToken.mockResolvedValue(tokenInfo);

      const addressInfo = {
        value: getAddress(faker.finance.ethereumAddress()),
        name: 'Test Address',
        logoUri: faker.image.url(),
      };
      addressLookups.getOrDefault.mockResolvedValue(addressInfo);

      const bridgeStatus: BridgeStatus = {
        status: 'DONE',
        substatus: 'COMPLETED',
        substatusMessage: null,
        transactionId: decoded.transactionId,
        receiving: {
          value: '1000000',
          txHash: faker.string.hexadecimal({ length: 64 }) as Hash,
          chainId: decoded.toChain.toString(),
          txLink: faker.internet.url(),
          token: {
            address: decoded.toToken,
            decimals: 18,
            symbol: 'RECV',
            name: 'Received Token',
            chainId: decoded.toChain.toString(),
            coinKey: null,
            logoURI: faker.image.url(),
            priceUSD: '1',
          },
          amount: '1000000',
          gasPrice: '0',
          gasUsed: '0',
          gasToken: {
            address: faker.string.hexadecimal({ length: 40 }) as Address,
            decimals: 18,
            symbol: 'ETH',
            name: 'Ethereum',
            chainId: decoded.toChain.toString(),
            coinKey: null,
            logoURI: faker.image.url(),
            priceUSD: '1',
          },
          gasAmount: '0',
          timestamp: null,
        },
        lifiExplorerLink: faker.internet.url(),
        fromAddress: faker.string.hexadecimal({ length: 40 }) as Address,
        toAddress: addressInfo.value,
        metadata: {
          integrator: faker.string.alpha({ length: 10 }),
        },
        bridgeExplorerLink: null,
      };
      bridgeRepository.getStatus.mockResolvedValue(bridgeStatus);

      const result = await mapper.mapSwapAndBridge({
        addressLookups,
        chainId,
        data,
        executionDate,
        safeAddress,
      });

      expect(addressLookups.forChain).toHaveBeenCalledWith(toChain.toString());
      expect(bridgeRepository.getStatus).toHaveBeenCalledTimes(1);
      expect(addressLookups.getOrDefault).toHaveBeenCalledWith(
        bridgeStatus.toAddress,
        ['CONTRACT'],
      );
      expect(result).toEqual({
        fromToken: new TokenInfo(tokenInfo),
        recipient: addressInfo,
        fromAmount: decoded.fromAmount.toString(),
        toChain: decoded.toChain.toString(),
        status: 'DONE',
        substatus: 'COMPLETED',
        toAmount: bridgeStatus.receiving.amount,
        toToken: {
          address: decoded.toToken,
          decimals: 18,
          symbol: 'RECV',
          name: 'Received Token',
          logoUri: bridgeStatus.receiving.token?.logoURI,
          trusted: true,
        },
        explorerUrl: bridgeStatus.lifiExplorerLink,
        fees: {
          integratorFee: decoded.fees.integratorFee.toString(),
          lifiFee: decoded.fees.lifiFee.toString(),
          tokenAddress: decoded.fees.tokenAddress,
        },
        humanDescription: null,
        type: 'SwapAndBridge',
      });
    });

    it('should map a historical bridge transaction with FAILED status', async () => {
      const executionDate = new Date();
      const decoded = {
        transactionId: faker.string.hexadecimal({
          length: 64,
        }) as Hex,
        fromToken,
        toAddress,
        toChain,
        fromAmount: BigInt(1000000),
        toToken: faker.string.hexadecimal({ length: 40 }) as Address,
        minAmount: BigInt(1000000),
        fees: {
          tokenAddress: faker.string.hexadecimal({
            length: 40,
          }) as Address,
          integratorFee: BigInt(100),
          lifiFee: BigInt(200),
          integratorAddress: faker.string.hexadecimal({
            length: 40,
          }) as Address,
        },
        bridge: 'lifi',
      };
      liFiDecoder.decodeBridgeAndMaybeSwap.mockReturnValue(decoded);

      const tokenInfo = {
        address: fromToken,
        decimals: 18,
        logoUri: faker.image.url(),
        name: 'Test Token',
        symbol: 'TEST',
        trusted: true,
        type: 'ERC20' as const,
      };
      tokenRepository.getToken.mockResolvedValue(tokenInfo);

      const addressInfo = {
        value: toAddress,
        name: 'Test Address',
        logoUri: faker.image.url(),
      };
      addressLookups.getOrDefault.mockResolvedValue(addressInfo);

      const bridgeStatus: BridgeStatus = {
        status: 'FAILED',
        substatus: 'UNKNOWN_FAILED_ERROR',
        substatusMessage: 'Transaction failed',
        sending: {
          txHash: faker.string.hexadecimal({ length: 64 }) as Hash,
          chainId,
          txLink: faker.internet.url(),
        },
      };
      bridgeRepository.getStatus.mockResolvedValue(bridgeStatus);

      const result = await mapper.mapSwapAndBridge({
        addressLookups,
        chainId,
        data,
        executionDate,
        safeAddress,
      });

      expect(addressLookups.forChain).toHaveBeenCalledWith(toChain.toString());
      expect(bridgeRepository.getStatus).toHaveBeenCalledTimes(1);
      expect(addressLookups.getOrDefault).toHaveBeenCalledWith(toAddress, [
        'CONTRACT',
      ]);
      expect(result).toEqual({
        fromToken: new TokenInfo(tokenInfo),
        recipient: addressInfo,
        fromAmount: decoded.fromAmount.toString(),
        toChain: decoded.toChain.toString(),
        status: 'FAILED',
        substatus: 'UNKNOWN_FAILED_ERROR',
        toAmount: null,
        toToken: null,
        explorerUrl: null,
        fees: {
          integratorFee: decoded.fees.integratorFee.toString(),
          lifiFee: decoded.fees.lifiFee.toString(),
          tokenAddress: decoded.fees.tokenAddress,
        },
        humanDescription: null,
        type: 'SwapAndBridge',
      });
    });

    it('should map a historical bridge transaction with PENDING status', async () => {
      const executionDate = new Date();
      const decoded = {
        transactionId: faker.string.hexadecimal({
          length: 64,
        }) as Hex,
        fromToken,
        toAddress,
        toChain,
        fromAmount: BigInt(1000000),
        toToken: faker.string.hexadecimal({ length: 40 }) as Address,
        minAmount: BigInt(1000000),
        fees: {
          tokenAddress: getAddress(faker.finance.ethereumAddress()),
          integratorFee: faker.number.bigInt(),
          lifiFee: faker.number.bigInt(),
          integratorAddress: getAddress(faker.finance.ethereumAddress()),
        },
        bridge: 'lifi',
      };
      liFiDecoder.decodeBridgeAndMaybeSwap.mockReturnValue(decoded);

      const tokenInfo = {
        address: fromToken,
        decimals: 18,
        logoUri: faker.image.url(),
        name: 'Test Token',
        symbol: 'TEST',
        trusted: true,
        type: 'ERC20' as const,
      };
      tokenRepository.getToken.mockResolvedValue(tokenInfo);

      const addressInfo = {
        value: getAddress(faker.finance.ethereumAddress()),
        name: 'Test Address',
        logoUri: faker.image.url(),
      };
      addressLookups.getOrDefault.mockResolvedValue(addressInfo);

      const bridgeStatus: BridgeStatus = {
        status: 'PENDING',
        toAddress: addressInfo.value,
        substatus: 'WAIT_SOURCE_CONFIRMATIONS',
        substatusMessage: 'Waiting for source confirmations',
      };
      bridgeRepository.getStatus.mockResolvedValue(bridgeStatus);

      const result = await mapper.mapSwapAndBridge({
        addressLookups,
        chainId,
        data,
        executionDate,
        safeAddress,
      });

      expect(addressLookups.forChain).toHaveBeenCalledWith(toChain.toString());
      expect(bridgeRepository.getStatus).toHaveBeenCalledTimes(1);
      expect(addressLookups.getOrDefault).toHaveBeenCalledWith(
        bridgeStatus.toAddress,
        ['CONTRACT'],
      );
      expect(result).toEqual({
        fromToken: new TokenInfo(tokenInfo),
        recipient: addressInfo,
        fromAmount: decoded.fromAmount.toString(),
        toChain: decoded.toChain.toString(),
        status: 'PENDING',
        substatus: 'WAIT_SOURCE_CONFIRMATIONS',
        toAmount: null,
        toToken: null,
        explorerUrl: null,
        fees: {
          integratorFee: decoded.fees.integratorFee.toString(),
          lifiFee: decoded.fees.lifiFee.toString(),
          tokenAddress: decoded.fees.tokenAddress,
        },
        humanDescription: null,
        type: 'SwapAndBridge',
      });
    });
  });
});
