// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address, Hex } from 'viem';
import { IRelayApi } from '#/domain/interfaces/relay-api.interface';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import {
  type Relay,
  RelaySchema,
} from '#/modules/relay/domain/entities/relay.entity';
import {
  type RelayTaskStatus,
  RelayTaskStatusSchema,
} from '#/modules/relay/domain/entities/relay-task-status.entity';
import { IRelayManager } from '#/modules/relay/domain/interfaces/relay-manager.interface';

@Injectable()
export class RelayRepository {
  constructor(
    @Inject(IRelayManager) private readonly relayManager: IRelayManager,
    @Inject(IRelayApi) private readonly relayApi: IRelayApi,
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
  ) {}

  async relay(args: {
    version: string;
    chainId: string;
    to: Address;
    data: Hex;
    gasLimit: bigint | null;
    safeTxHash?: Hex;
    acceptUnverifiedSimulation?: boolean;
  }): Promise<Relay> {
    const { relayer } = await this.chainsRepository.getChain(args.chainId);
    const relay = await this.relayManager
      .getRelayer({ relayer, data: args.data })
      .relay({
        ...args,
        simulationEnabled:
          relayer?.enableTenderlySimulationBeforeRelay ?? false,
      });
    return RelaySchema.parse(relay);
  }

  /** Submits a transaction without any relayer limits, for callers that pay for it themselves. */
  async relayWithoutLimits(args: {
    chainId: string;
    to: Address;
    data: Hex;
    safeTxHash?: Hex;
  }): Promise<Relay> {
    const relay = await this.relayApi.relay(args);
    return RelaySchema.parse(relay);
  }

  async getTaskStatus(args: {
    chainId: string;
    taskId: string;
  }): Promise<RelayTaskStatus> {
    const taskStatus = await this.relayApi.getTaskStatus(args);
    return RelayTaskStatusSchema.parse(taskStatus);
  }

  async getRelaysRemaining(args: {
    chainId: string;
    address: Address;
    isCreation?: boolean;
    safeTxHash?: Hex;
  }): Promise<{ remaining: number; limit: number }> {
    const { relayer } = await this.chainsRepository.getChain(args.chainId);
    return this.relayManager.getFreeRelayer(relayer).getRelaysRemaining(args);
  }
}
