// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { encodeFunctionData, type Hex, slice } from 'viem';
import Safe130 from '#/abis/safe/v1.3.0/GnosisSafe.abi';
import {
  addOwnerWithThresholdEncoder,
  changeThresholdEncoder,
  execTransactionEncoder,
  removeOwnerEncoder,
  setupEncoder,
  swapOwnerEncoder,
} from '#/modules/contracts/domain/__tests__/encoders/safe-encoder.builder';
import { SafeDecoder } from '#/modules/contracts/domain/decoders/safe-decoder.helper';

describe('SafeDecoder', () => {
  let target: SafeDecoder;

  beforeEach(() => {
    vi.resetAllMocks();
    target = new SafeDecoder();
  });

  describe('decodeFunctionData', () => {
    it('decodes a setup function call correctly', () => {
      const setup = setupEncoder();
      const args = setup.build();
      const data = setup.encode();

      expect(target.decodeFunctionData({ data })).toEqual({
        functionName: 'setup',
        args: [
          args.owners,
          args.threshold,
          args.to,
          args.data,
          args.fallbackHandler,
          args.paymentToken,
          args.payment,
          args.paymentReceiver,
        ],
      });
    });

    it('decodes an addOwnerWithThreshold function call correctly', () => {
      const addOwnerWithThreshold = addOwnerWithThresholdEncoder();
      const args = addOwnerWithThreshold.build();
      const data = addOwnerWithThreshold.encode();

      expect(target.decodeFunctionData({ data })).toEqual({
        functionName: 'addOwnerWithThreshold',
        args: [args.owner, args.threshold],
      });
    });

    it('decodes a removeOwner function call correctly', () => {
      const removeOwner = removeOwnerEncoder();
      const args = removeOwner.build();
      const data = removeOwner.encode();

      expect(target.decodeFunctionData({ data })).toEqual({
        functionName: 'removeOwner',
        args: [args.prevOwner, args.owner, args.threshold],
      });
    });

    it('decodes a swapOwner function call correctly', () => {
      const swapOwner = swapOwnerEncoder();
      const args = swapOwner.build();
      const data = swapOwner.encode();

      expect(target.decodeFunctionData({ data })).toEqual({
        functionName: 'swapOwner',
        args: [args.prevOwner, args.oldOwner, args.newOwner],
      });
    });

    it('decodes a changeThreshold function call correctly', () => {
      const changeThreshold = changeThresholdEncoder();
      const args = changeThreshold.build();
      const data = changeThreshold.encode();

      expect(target.decodeFunctionData({ data })).toEqual({
        functionName: 'changeThreshold',
        args: [args.threshold],
      });
    });

    it('decodes an execTransaction function call correctly', () => {
      const execTransaction = execTransactionEncoder();
      const args = execTransaction.build();
      const data = execTransaction.encode();

      expect(target.decodeFunctionData({ data })).toEqual({
        functionName: 'execTransaction',
        args: [
          args.to,
          args.value,
          args.data,
          args.operation,
          args.safeTxGas,
          args.baseGas,
          args.gasPrice,
          args.gasToken,
          args.refundReceiver,
          args.signatures,
        ],
      });
    });
  });

  describe('isCall', () => {
    it('returns true if the data is a valid function call', () => {
      for (const encoder of [
        setupEncoder,
        addOwnerWithThresholdEncoder,
        removeOwnerEncoder,
        swapOwnerEncoder,
        changeThresholdEncoder,
      ]) {
        const data = encoder().encode();

        expect(target.isCall(data)).toBe(true);
      }
    });

    it('returns false if the data is not a valid function call', () => {
      const data = '0x';

      expect(target.isCall(data)).toBe(false);
    });
  });

  describe('decodeApprovedHash', () => {
    const approveHashData = (hashToApprove: Hex): Hex =>
      encodeFunctionData({
        abi: Safe130,
        functionName: 'approveHash',
        args: [hashToApprove],
      });

    it('returns the hash an approveHash call approves', () => {
      const hashToApprove = faker.string.hexadecimal({
        length: 64,
        casing: 'lower',
      }) as Hex;

      expect(target.decodeApprovedHash(approveHashData(hashToApprove))).toBe(
        hashToApprove,
      );
    });

    it('returns null for another Safe call', () => {
      const data = changeThresholdEncoder().encode();

      expect(target.decodeApprovedHash(data)).toBeNull();
    });

    it('returns null for data with the approveHash selector that does not decode', () => {
      const hashToApprove = faker.string.hexadecimal({
        length: 64,
        casing: 'lower',
      }) as Hex;
      const data = slice(approveHashData(hashToApprove), 0, 20);

      expect(target.helpers.isApproveHash(data)).toBe(true);
      expect(target.decodeApprovedHash(data)).toBeNull();
    });

    it('returns null for empty data', () => {
      expect(target.decodeApprovedHash('0x')).toBeNull();
    });
  });
});
