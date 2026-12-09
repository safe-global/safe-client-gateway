// SPDX-License-Identifier: FSL-1.1-MIT
import { Injectable } from '@nestjs/common';
import type { Hex } from 'viem';
import Safe130 from '#/abis/safe/v1.3.0/GnosisSafe.abi';
import { AbiDecoder } from '#/modules/contracts/domain/decoders/abi-decoder.helper';

@Injectable()
export class SafeDecoder extends AbiDecoder<typeof Safe130> {
  constructor() {
    super(Safe130);
  }

  isCall(data: Hex): boolean {
    try {
      this.decodeFunctionData({ data });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The hash an `approveHash` call approves, or null for any other data.
   * `isApproveHash` only matches the selector, so calldata that shares it but
   * fails to decode is not an `approveHash` call.
   */
  decodeApprovedHash(data: Hex): Hex | null {
    if (!this.helpers.isApproveHash(data)) {
      return null;
    }
    try {
      const decoded = this.decodeFunctionData({ data });
      return decoded.functionName === 'approveHash' ? decoded.args[0] : null;
    } catch {
      return null;
    }
  }
}
