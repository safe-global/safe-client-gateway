// SPDX-License-Identifier: FSL-1.1-MIT
import { Injectable } from '@nestjs/common';
import type { Address, Hex } from 'viem';
import { RelayRepository } from '#/modules/relay/domain/relay.repository';
import type { RelayDto } from '#/modules/relay/routes/entities/relay.dto.entity';
import { Relay } from '#/modules/relay/routes/entities/relay.entity';
import { RelayTaskStatus } from '#/modules/relay/routes/entities/relay-task-status.entity';
import { RelaysRemaining } from '#/modules/relay/routes/entities/relays-remaining.entity';

@Injectable()
export class RelayService {
  constructor(private readonly relayRepository: RelayRepository) {}

  async relay(args: { chainId: string; relayDto: RelayDto }): Promise<Relay> {
    const relay = await this.relayRepository.relay({
      version: args.relayDto.version,
      chainId: args.chainId,
      to: args.relayDto.to,
      data: args.relayDto.data,
      gasLimit: args.relayDto.gasLimit,
      safeTxHash: args.relayDto.safeTxHash,
      acceptUnverifiedSimulation: args.relayDto.acceptUnverifiedSimulation,
    });

    return new Relay(relay);
  }

  async getTaskStatus(args: {
    chainId: string;
    taskId: string;
  }): Promise<RelayTaskStatus> {
    const taskStatus = await this.relayRepository.getTaskStatus({
      chainId: args.chainId,
      taskId: args.taskId,
    });

    return new RelayTaskStatus(taskStatus);
  }

  async getRelaysRemaining(args: {
    chainId: string;
    safeAddress: Address;
    isCreation?: boolean;
    safeTxHash?: Hex;
  }): Promise<{ remaining: number; limit: number }> {
    const relaysRemaining = await this.relayRepository.getRelaysRemaining({
      chainId: args.chainId,
      address: args.safeAddress,
      isCreation: args.isCreation,
      safeTxHash: args.safeTxHash,
    });

    return new RelaysRemaining(relaysRemaining);
  }
}
