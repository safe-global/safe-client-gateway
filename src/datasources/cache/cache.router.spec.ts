// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { getAddress, zeroAddress } from 'viem';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { BaseDataDecoded } from '#/modules/data-decoder/domain/v2/entities/data-decoded.entity';
import { Origin } from '#/modules/fees/domain/entities/origin.entity';

const address = getAddress(faker.finance.ethereumAddress());

describe('CacheRouter', () => {
  describe('Safenet checks daily counter key', () => {
    const spaceId = faker.number.int({ min: 1 });
    const day = '2026-10-21';

    it('differs per workspace and per UTC day', () => {
      const key = CacheRouter.getSafenetChecksRateLimitCacheKey({
        spaceId,
        day,
      });

      expect(
        CacheRouter.getSafenetChecksRateLimitCacheKey({
          spaceId: spaceId + 1,
          day,
        }),
      ).not.toBe(key);
      expect(
        CacheRouter.getSafenetChecksRateLimitCacheKey({
          spaceId,
          day: '2026-10-22',
        }),
      ).not.toBe(key);
      expect(
        CacheRouter.getSafenetChecksRateLimitCacheKey({ spaceId, day }),
      ).toBe(key);
    });
  });

  describe('portfolio cache keys', () => {
    it('should use distinct keys for positions and wallet portfolio endpoints', () => {
      const portfolioDir = CacheRouter.getPortfolioCacheDir({
        address,
        fiatCode: 'USD',
      });
      const walletPortfolioDir = CacheRouter.getZerionWalletPortfolioCacheDir({
        address,
        fiatCode: 'USD',
      });

      expect(portfolioDir.key).toBe(`portfolio_${address}_zerion`);
      expect(walletPortfolioDir.key).toBe(`zerion_wallet_portfolio_${address}`);
      expect(portfolioDir.key).not.toBe(walletPortfolioDir.key);
    });

    it('should produce correct cache dir for positions endpoint', () => {
      const dir = CacheRouter.getPortfolioCacheDir({
        address,
        fiatCode: 'USD',
        isTestnet: false,
      });

      expect(dir.key).toBe(`portfolio_${address}_zerion`);
      expect(dir.field).toBe('usd');
    });

    it('should produce correct cache dir for wallet portfolio endpoint', () => {
      const dir = CacheRouter.getZerionWalletPortfolioCacheDir({
        address,
        fiatCode: 'EUR',
        isTestnet: true,
      });

      expect(dir.key).toBe(`zerion_wallet_portfolio_${address}`);
      expect(dir.field).toBe('eur_testnet');
    });

    it('should normalize fiatCode to lowercase for cache key consistency', () => {
      const dirLower = CacheRouter.getPortfolioCacheDir({
        address,
        fiatCode: 'usd',
      });
      const dirUpper = CacheRouter.getPortfolioCacheDir({
        address,
        fiatCode: 'USD',
      });

      expect(dirLower.key).toBe(dirUpper.key);
      expect(dirLower.field).toBe(dirUpper.field);
      expect(dirLower.field).toBe('usd');
    });
  });

  describe('contract analysis cache keys', () => {
    const chainId = faker.string.numeric();
    const contracts = [{ address, isDelegateCall: false }];

    it('should include the Safe address in the key', () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const otherSafeAddress = getAddress(faker.finance.ethereumAddress());

      const dir = CacheRouter.getContractAnalysisCacheDir({
        chainId,
        safeAddress,
        contracts,
      });
      const otherDir = CacheRouter.getContractAnalysisCacheDir({
        chainId,
        safeAddress: otherSafeAddress,
        contracts,
      });

      expect(dir.key).toBe(`${chainId}_contract_analysis_${safeAddress}`);
      expect(otherDir.key).toBe(
        `${chainId}_contract_analysis_${otherSafeAddress}`,
      );
      expect(otherDir.field).toBe(dir.field);
    });
  });

  describe('deadlock analysis cache keys', () => {
    const chainId = '1';
    const safeAddress = getAddress(faker.finance.ethereumAddress());

    const addOwnerDecoded: BaseDataDecoded = {
      method: 'addOwnerWithThreshold',
      parameters: [
        { name: 'owner', type: 'address', value: address },
        { name: '_threshold', type: 'uint256', value: '1' },
      ],
    } as BaseDataDecoded;

    const changeThresholdDecoded: BaseDataDecoded = {
      method: 'changeThreshold',
      parameters: [{ name: '_threshold', type: 'uint256', value: '2' }],
    } as BaseDataDecoded;

    it('should accept an array with a single item', () => {
      const dir = CacheRouter.getDeadlockAnalysisCacheDir({
        chainId,
        safeAddress,
        dataDecoded: [addOwnerDecoded],
      });

      expect(dir.key).toBe(`${chainId}_deadlock_analysis_${safeAddress}`);
      expect(dir.field).toEqual(expect.any(String));
      expect(dir.field.length).toBe(64); // sha256 hex
    });

    it('should produce different hashes for different orderings', () => {
      const dir1 = CacheRouter.getDeadlockAnalysisCacheDir({
        chainId,
        safeAddress,
        dataDecoded: [addOwnerDecoded, changeThresholdDecoded],
      });
      const dir2 = CacheRouter.getDeadlockAnalysisCacheDir({
        chainId,
        safeAddress,
        dataDecoded: [changeThresholdDecoded, addOwnerDecoded],
      });

      expect(dir1.key).toBe(dir2.key);
      expect(dir1.field).not.toBe(dir2.field);
    });

    it('should produce different hashes for single vs multiple items', () => {
      const dirSingle = CacheRouter.getDeadlockAnalysisCacheDir({
        chainId,
        safeAddress,
        dataDecoded: [addOwnerDecoded],
      });
      const dirMulti = CacheRouter.getDeadlockAnalysisCacheDir({
        chainId,
        safeAddress,
        dataDecoded: [addOwnerDecoded, changeThresholdDecoded],
      });

      expect(dirSingle.field).not.toBe(dirMulti.field);
    });
  });

  describe('fee preview cache keys', () => {
    const chainId = '1';
    const safeAddress = getAddress(faker.finance.ethereumAddress());

    describe('getRelayFeePreviewCacheDir', () => {
      const baseArgs = {
        chainId,
        safeAddress,
        to: getAddress(faker.finance.ethereumAddress()),
        value: '1000000000000000000',
        data: '0x',
        operation: 0,
        gasToken: zeroAddress,
        threshold: 1,
        nonce: '0',
        origin: Origin.NATIVE,
        fiatCode: 'USD',
      };

      it('should produce correct cache dir key', () => {
        const dir = CacheRouter.getRelayFeePreviewCacheDir(baseArgs);

        expect(dir.key).toBe(`${chainId}_relay_fee_preview_${safeAddress}`);
        expect(dir.field.length).toBe(64); // sha256 hex
      });

      it.each([
        ['to', getAddress(faker.finance.ethereumAddress())],
        ['nonce', '1'],
        ['origin', Origin.SAFE_APP],
        ['fiatCode', 'EUR'],
      ] as const)(
        'should produce a different hash when %s differs',
        (field, value) => {
          const dir1 = CacheRouter.getRelayFeePreviewCacheDir(baseArgs);
          const dir2 = CacheRouter.getRelayFeePreviewCacheDir({
            ...baseArgs,
            [field]: value,
          });

          expect(dir1.key).toBe(dir2.key);
          expect(dir1.field).not.toBe(dir2.field);
        },
      );

      it('should default origin and fiatCode the same as their explicit values', () => {
        const { origin, fiatCode, ...rest } = baseArgs;
        const dirDefaulted = CacheRouter.getRelayFeePreviewCacheDir(rest);
        const dirExplicit = CacheRouter.getRelayFeePreviewCacheDir({
          ...rest,
          origin: Origin.NATIVE,
          fiatCode: 'USD',
        });

        expect(dirDefaulted.field).toBe(dirExplicit.field);
      });
    });

    describe('getGtfFeePreviewCacheDir', () => {
      const baseArgs = {
        chainId,
        safeAddress,
        to: getAddress(faker.finance.ethereumAddress()),
        value: '1000000000000000000',
        data: '0x',
        operation: 0,
        nonce: '0',
        gasToken: zeroAddress,
        threshold: 1,
        origin: Origin.NATIVE,
      };

      it('should produce correct cache dir key', () => {
        const dir = CacheRouter.getGtfFeePreviewCacheDir(baseArgs);

        expect(dir.key).toBe(`${chainId}_gtf_fee_preview_${safeAddress}`);
        expect(dir.field.length).toBe(64); // sha256 hex
      });

      it.each([
        ['to', getAddress(faker.finance.ethereumAddress())],
        ['nonce', '1'],
        ['origin', Origin.SAFE_APP],
      ] as const)(
        'should produce a different hash when %s differs',
        (field, value) => {
          const dir1 = CacheRouter.getGtfFeePreviewCacheDir(baseArgs);
          const dir2 = CacheRouter.getGtfFeePreviewCacheDir({
            ...baseArgs,
            [field]: value,
          });

          expect(dir1.key).toBe(dir2.key);
          expect(dir1.field).not.toBe(dir2.field);
        },
      );

      it('should default origin the same as its explicit value', () => {
        const { origin, ...rest } = baseArgs;
        const dirDefaulted = CacheRouter.getGtfFeePreviewCacheDir(rest);
        const dirExplicit = CacheRouter.getGtfFeePreviewCacheDir({
          ...rest,
          origin: Origin.NATIVE,
        });

        expect(dirDefaulted.field).toBe(dirExplicit.field);
      });
    });

    it('should not collide between relay and GTF cache dirs for the same transaction', () => {
      const shared = {
        chainId,
        safeAddress,
        to: getAddress(faker.finance.ethereumAddress()),
        value: '1000000000000000000',
        data: '0x',
        operation: 0,
        nonce: '0',
        gasToken: zeroAddress,
        threshold: 1,
        origin: Origin.NATIVE,
      };

      const relayDir = CacheRouter.getRelayFeePreviewCacheDir({
        ...shared,
        fiatCode: 'USD',
      });
      const gtfDir = CacheRouter.getGtfFeePreviewCacheDir(shared);

      expect(relayDir.key).not.toBe(gtfDir.key);
    });
  });

  describe('getSafeQueueMultisigTransactionCacheDir', () => {
    const chainId = '1';
    const safeTransactionHash = faker.string.hexadecimal({ length: 64 });

    it('Should produce a key under the safe_queue_multisig_transaction namespace, distinct from the tx-service key', () => {
      const queueDir = CacheRouter.getSafeQueueMultisigTransactionCacheDir({
        chainId,
        safeTransactionHash,
      });
      const txDir = CacheRouter.getMultisigTransactionCacheDir({
        chainId,
        safeTransactionHash,
      });

      expect(queueDir.key).not.toBe(txDir.key);
      expect(queueDir.key).toBe(
        `${chainId}_safe_queue_multisig_transaction_${safeTransactionHash}`,
      );
    });
  });

  describe('getSafeQueueMultisigTransactionsBatchCacheDir', () => {
    const chainId = '1';

    it('produces distinct fields for distinct sets of hashes under the same key', () => {
      const hashesA = [
        faker.string.hexadecimal({ length: 64 }),
        faker.string.hexadecimal({ length: 64 }),
      ];
      const hashesB = [faker.string.hexadecimal({ length: 64 })];

      const dirA = CacheRouter.getSafeQueueMultisigTransactionsBatchCacheDir({
        chainId,
        safeTxHashes: hashesA,
      });
      const dirB = CacheRouter.getSafeQueueMultisigTransactionsBatchCacheDir({
        chainId,
        safeTxHashes: hashesB,
      });

      expect(dirA.key).toBe(dirB.key);
      expect(dirA.field).not.toBe(dirB.field);
    });

    it('is deterministic for the same set of hashes', () => {
      const hashes = [
        faker.string.hexadecimal({ length: 64 }),
        faker.string.hexadecimal({ length: 64 }),
      ];

      const dir1 = CacheRouter.getSafeQueueMultisigTransactionsBatchCacheDir({
        chainId,
        safeTxHashes: hashes,
      });
      const dir2 = CacheRouter.getSafeQueueMultisigTransactionsBatchCacheDir({
        chainId,
        safeTxHashes: hashes,
      });

      expect(dir1.field).toBe(dir2.field);
    });
  });

  describe('getTokenApprovalsCacheDir', () => {
    const chainId = faker.string.numeric();
    const safeAddress = getAddress(faker.finance.ethereumAddress());
    const pageSize = faker.number.int({ min: 1, max: 100 });
    const cursor = faker.string.alphanumeric({ length: 40 });

    it('keys every page of a Safe under the key its clear deletes', () => {
      const dir = CacheRouter.getTokenApprovalsCacheDir({
        chainId,
        safeAddress,
        pageSize,
        cursor,
      });

      expect(dir.key).toBe(
        CacheRouter.getTokenApprovalsCacheKey({ chainId, safeAddress }),
      );
      expect(dir.key).toBe(`${chainId}_token_approvals_${safeAddress}`);
    });

    it('stores each page under its page size and cursor', () => {
      expect(
        CacheRouter.getTokenApprovalsCacheDir({
          chainId,
          safeAddress,
          pageSize,
          cursor,
        }).field,
      ).toBe(`${pageSize}_${cursor}`);
      expect(
        CacheRouter.getTokenApprovalsCacheDir({
          chainId,
          safeAddress,
          pageSize,
          cursor: null,
        }).field,
      ).toBe(`${pageSize}_`);
    });
  });

  describe('getSpaceTransactionQueueCacheDir', () => {
    const spaceId = faker.number.int({ min: 1 });
    const safes = [
      `${getAddress(faker.finance.ethereumAddress())}:1`,
      `${getAddress(faker.finance.ethereumAddress())}:1:10`,
    ];
    const limit = faker.number.int({ min: 1, max: 100 });
    const offset = faker.number.int({ min: 0, max: 500 });

    it('keys every page of a Space under the key its clear deletes', () => {
      const dir = CacheRouter.getSpaceTransactionQueueCacheDir({
        spaceId,
        safes,
        limit,
        offset,
      });

      expect(dir.key).toBe(
        CacheRouter.getSpaceTransactionQueueCacheKey(spaceId),
      );
    });

    it('does not depend on the order of the Safes', () => {
      const dir = CacheRouter.getSpaceTransactionQueueCacheDir({
        spaceId,
        safes,
        limit,
        offset,
      });
      const reversed = CacheRouter.getSpaceTransactionQueueCacheDir({
        spaceId,
        safes: safes.toReversed(),
        limit,
        offset,
      });

      expect(reversed.field).toBe(dir.field);
    });

    it('produces distinct fields for distinct pages and sets of Safes', () => {
      const pages: Array<
        Parameters<typeof CacheRouter.getSpaceTransactionQueueCacheDir>[0]
      > = [
        { spaceId, safes, limit: 10, offset: 0 },
        { spaceId, safes, limit: 10, offset: 10 },
        { spaceId, safes, limit: 20, offset: 0 },
        { spaceId, safes: safes.slice(1), limit: 10, offset: 0 },
      ];
      const fields = pages.map(
        (page) => CacheRouter.getSpaceTransactionQueueCacheDir(page).field,
      );

      expect(new Set(fields).size).toBe(fields.length);
    });
  });

  describe('getSafeQueueMultisigTransactionsCacheKey', () => {
    const chainId = '1';
    const safeAddress = getAddress(faker.finance.ethereumAddress());

    it('Should produce a key under the safe_queue_multisig_transactions namespace, distinct from the tx-service key', () => {
      const queueListKey = CacheRouter.getSafeQueueMultisigTransactionsCacheKey(
        {
          chainId,
          safeAddress,
        },
      );
      const txListKey = CacheRouter.getMultisigTransactionsCacheKey({
        chainId,
        safeAddress,
      });

      expect(queueListKey).not.toBe(txListKey);
      expect(queueListKey).toBe(
        `${chainId}_safe_queue_multisig_transactions_${safeAddress}`,
      );
    });
  });

  describe('getSafeQueuedTransactionsCacheDir', () => {
    const chainId = '1';
    const safeAddress = getAddress(faker.finance.ethereumAddress());

    it('Should produce a cache dir under the safe_queue_multisig_transactions key with a queue_-prefixed field', () => {
      const dir = CacheRouter.getSafeQueuedTransactionsCacheDir({
        chainId,
        safeAddress,
        nonceOrder: 'asc',
        limit: 10,
        offset: 0,
      });

      expect(dir.key).toBe(
        `${chainId}_safe_queue_multisig_transactions_${safeAddress}`,
      );
      expect(dir.field).toBe('safe_queue_asc_10_0');
    });
  });

  describe('getSafeQueueMessageByHashCacheDir', () => {
    const chainId = '1';
    const messageHash = faker.string.hexadecimal({ length: 64 });

    it('Should produce a key under the safe_queue_message namespace', () => {
      const queueDir = CacheRouter.getSafeQueueMessageByHashCacheDir({
        chainId,
        messageHash,
      });

      expect(queueDir.key).toBe(`${chainId}_safe_queue_message_${messageHash}`);
    });
  });

  describe('getSafeQueueMessagesBySafeCacheDir', () => {
    const chainId = '1';
    const safeAddress = getAddress(faker.finance.ethereumAddress());

    it('Should produce a key under the safe_queue_messages namespace', () => {
      const queueDir = CacheRouter.getSafeQueueMessagesBySafeCacheDir({
        chainId,
        safeAddress,
        limit: 5,
        offset: 0,
      });

      expect(queueDir.key).toBe(
        `${chainId}_safe_queue_messages_${safeAddress}`,
      );
      expect(queueDir.field).toBe('5_0');
    });
  });

  describe('getSafeQueueDelegatesCacheKey', () => {
    const chainId = '1';
    const safeAddress = getAddress(faker.finance.ethereumAddress());

    it('Should produce a key under the safe_queue_delegates namespace, distinct from the tx-service key', () => {
      const queueKey = CacheRouter.getSafeQueueDelegatesCacheKey({
        chainId,
        safeAddress,
      });
      const txKey = CacheRouter.getDelegatesCacheKey({
        chainId,
        safeAddress,
      });

      expect(queueKey).not.toBe(txKey);
      expect(queueKey).toBe(`${chainId}_safe_queue_delegates_${safeAddress}`);
    });
  });
});
