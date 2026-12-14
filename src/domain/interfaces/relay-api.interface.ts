// SPDX-License-Identifier: FSL-1.1-MIT

import type { Address, Hex } from 'viem';
import type { Relay } from '#/modules/relay/domain/entities/relay.entity';
import type { RelayTaskStatus } from '#/modules/relay/domain/entities/relay-task-status.entity';
import type { Raw } from '#/validation/entities/raw.entity';

export const IRelayApi = Symbol('IRelayApi');

export interface IRelayApi {
  relay(args: {
    chainId: string;
    to: Address;
    data: string;
    safeTxHash?: Hex;
  }): Promise<Raw<Relay>>;

  getTaskStatus(args: {
    chainId: string;
    taskId: string;
  }): Promise<Raw<RelayTaskStatus>>;
}
