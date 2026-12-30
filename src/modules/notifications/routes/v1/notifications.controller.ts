// SPDX-License-Identifier: FSL-1.1-MIT

import type { UUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Address, Hex } from 'viem';
import {
  keccak256,
  recoverAddress,
  recoverMessageAddress,
  toBytes,
} from 'viem';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { DeviceType } from '#/modules/notifications/domain/v1/entities/device.entity';
import { NotificationType } from '#/modules/notifications/domain/v2/entities/notification.entity';
import {
  RegisterDeviceDto,
  RegisterDeviceDtoSchema,
} from '#/modules/notifications/routes/v1/entities/register-device.dto.entity';
import type { UpsertSubscriptionsSafesDto } from '#/modules/notifications/routes/v2/entities/upsert-subscriptions.dto.entity';
import { NotificationsServiceV2 } from '#/modules/notifications/routes/v2/notifications.service';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { UuidSchema } from '#/validation/entities/schemas/uuid.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('notifications')
@Controller({ path: '', version: '1' })
export class NotificationsController {
  private static REGISTRATION_TIMESTAMP_EXPIRY = 5 * 60;
  constructor(
    @Inject(NotificationsServiceV2)
    private readonly notificationServiceV2: NotificationsServiceV2,
  ) {}

  @ApiOperation({
    deprecated: true,
    summary: 'Register device for notifications (deprecated)',
    description:
      'Registers a device to receive push notifications for Safe events. This endpoint is deprecated, please use the v2 version instead.',
  })
  @ApiBody({
    type: RegisterDeviceDto,
    description:
      'Device registration data including device token, UUID, and Safe registrations with signatures',
  })
  @ApiOkResponse({
    description: 'Device registered successfully for notifications',
  })
  @ApiBadRequestResponse({
    description: 'Expired timestamp',
  })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid device data or malformed signature',
  })
  @Post('register/notifications')
  @HttpCode(200)
  async registerDevice(
    @Body(new ValidationPipe(RegisterDeviceDtoSchema))
    registerDeviceDto: RegisterDeviceDto,
  ): Promise<void> {
    if (registerDeviceDto.timestamp) {
      this.validateTimestamp(Number.parseInt(registerDeviceDto.timestamp, 10));
    }

    const compatibleV2Requests =
      await this.createV2RegisterDto(registerDeviceDto);

    const deleteAllDeviceOwners =
      registerDeviceDto.deviceType !== DeviceType.Web;

    if (deleteAllDeviceOwners && registerDeviceDto.uuid) {
      // Some clients, such as the mobile app, do not call the delete endpoint to remove an owner key.
      // Instead, they resend the updated list of owners without the key they want to delete.
      // In such cases, we need to clear all the previous owners to ensure the update is applied correctly.
      try {
        await this.notificationServiceV2.deleteDevice(registerDeviceDto.uuid);
      } catch (error) {
        // Nothing to clear for a device that is new or was deleted before
        if (!(error instanceof NotFoundException)) {
          throw error;
        }
      }
    }

    await Promise.all(
      compatibleV2Requests.map((compatibleV2Request) =>
        this.notificationServiceV2.upsertSubscriptions(compatibleV2Request),
      ),
    );
  }

  private async createV2RegisterDto(
    args: RegisterDeviceDto,
  ): Promise<
    Array<Parameters<NotificationsServiceV2['upsertSubscriptions']>[0]>
  > {
    const safeV2Array: Array<
      Parameters<NotificationsServiceV2['upsertSubscriptions']>[0] & {
        upsertSubscriptionsDto: {
          safes: Array<UpsertSubscriptionsSafesDto>;
          signature: Hex;
        };
      }
    > = [];

    const safesV1Registrations = args.safeRegistrations;

    for (const safeV1Registration of safesV1Registrations) {
      const signatureArray = safeV1Registration.signatures.length
        ? safeV1Registration.signatures
        : [undefined]; // The signature for mobile clients can be empty so we need to pass undefined here
      for (const safeV1Signature of signatureArray) {
        if (safeV1Registration.safes.length) {
          const safeV2: Parameters<
            NotificationsServiceV2['upsertSubscriptions']
          >[0] & {
            upsertSubscriptionsDto: {
              safes: Array<UpsertSubscriptionsSafesDto>;
              signature: Hex;
            };
          } = {
            upsertSubscriptionsDto: {
              cloudMessagingToken: args.cloudMessagingToken,
              deviceType: args.deviceType,
              deviceUuid: (args.uuid as UUID) || undefined,
              safes: [],
              signature: (safeV1Signature as Hex) ?? undefined,
            },
            authPayload: new AuthPayload(),
          };
          const uniqueSafeAddresses = new Set(safeV1Registration.safes);
          for (const safeAddresses of uniqueSafeAddresses) {
            safeV2.upsertSubscriptionsDto.safes.push({
              address: safeAddresses,
              chainId: safeV1Registration.chainId,
              notificationTypes: Object.values(NotificationType),
            });
          }
          safeV2Array.push(safeV2);
        }
      }
    }

    for (const [index, safeV2] of safeV2Array.entries()) {
      const safeAddresses = safeV2.upsertSubscriptionsDto.safes.map(
        (safeV2Safes) => safeV2Safes.address,
      );

      let recoveredAddress: Address | undefined;
      if (safeV2.upsertSubscriptionsDto.signature) {
        recoveredAddress = await this.recoverAddress({
          registerDeviceDto: args,
          safeV2Dto: safeV2,
          safeAddresses,
        });
      }

      safeV2.authPayload.chain_id =
        safeV2.upsertSubscriptionsDto.safes[0].chainId;
      safeV2.authPayload.signer_address = recoveredAddress;

      safeV2Array[index].authPayload = safeV2.authPayload;
    }

    return safeV2Array;
  }

  private validateTimestamp(timestamp: number): void {
    const now = Date.now();
    const expires = Math.floor(
      (now + NotificationsController.REGISTRATION_TIMESTAMP_EXPIRY) / 1000,
    );

    if (
      Math.abs(expires - timestamp) >
      NotificationsController.REGISTRATION_TIMESTAMP_EXPIRY
    ) {
      throw new BadRequestException('The signature is expired!');
    }
  }

  private async recoverAddress(args: {
    registerDeviceDto: RegisterDeviceDto;
    safeV2Dto: Parameters<NotificationsServiceV2['upsertSubscriptions']>[0] & {
      upsertSubscriptionsDto: {
        safes: Array<UpsertSubscriptionsSafesDto>;
        signature: Hex;
      };
    };
    safeAddresses: Array<Address>;
  }): Promise<Address> {
    /**
     * @todo Explore the feasibility of using a unified method to recover signatures for both web and other clients.
     */
    try {
      if (args.registerDeviceDto.deviceType === DeviceType.Web) {
        return await recoverMessageAddress({
          message: {
            raw: this.messageToRecover(args),
          },
          signature: args.safeV2Dto.upsertSubscriptionsDto.signature,
        });
      }
      return await recoverAddress({
        hash: this.messageToRecover(args),
        signature: args.safeV2Dto.upsertSubscriptionsDto.signature,
      });
    } catch {
      // Recovery throws on malformed signatures (length, v, r/s), a client error
      throw new HttpExceptionNoLog(
        'Invalid signature',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }

  @ApiOperation({
    deprecated: true,
    summary: 'Unregister device (deprecated)',
    description:
      'Removes a device from receiving notifications. This endpoint is deprecated, please use the v2 version instead.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID (kept for backward compatibility)',
    example: '1',
  })
  @ApiParam({
    name: 'uuid',
    type: 'string',
    description: 'Device UUID to unregister',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiNoContentResponse({
    description: 'Device unregistered successfully',
  })
  @Delete('chains/:chainId/notifications/devices/:uuid')
  async unregisterDevice(
    @Param('chainId') _: string, // We need to keep this parameter for the swagger documentation
    @Param('uuid', new ValidationPipe(UuidSchema)) uuid: UUID,
  ): Promise<void> {
    await this.notificationServiceV2.deleteDevice(uuid);
  }

  @ApiOperation({
    deprecated: true,
    summary: 'Unregister Safe from device (deprecated)',
    description:
      'Removes a specific Safe from receiving notifications on a device. This endpoint is deprecated, please use the v2 version instead.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'uuid',
    type: 'string',
    description: 'Device UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiNoContentResponse({
    description: 'Safe unregistered from device notifications successfully',
  })
  @Delete('chains/:chainId/notifications/devices/:uuid/safes/:safeAddress')
  async unregisterSafe(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('uuid', new ValidationPipe(UuidSchema)) uuid: UUID,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
  ): Promise<void> {
    await this.notificationServiceV2.deleteSubscription({
      deviceUuid: uuid,
      chainId: chainId,
      safeAddress: safeAddress,
    });
  }

  private messageToRecover(args: {
    registerDeviceDto: RegisterDeviceDto;
    safeV2Dto: Parameters<NotificationsServiceV2['upsertSubscriptions']>[0] & {
      upsertSubscriptionsDto: {
        safes: Array<UpsertSubscriptionsSafesDto>;
        signature: Hex;
      };
    };
    safeAddresses: Array<Address>;
  }): Address {
    return keccak256(
      toBytes(
        `gnosis-safe${args.registerDeviceDto.timestamp}${args.registerDeviceDto.uuid}${args.registerDeviceDto.cloudMessagingToken}${args.safeAddresses.sort().join('')}`,
      ),
    );
  }
}
