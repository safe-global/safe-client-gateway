// SPDX-License-Identifier: FSL-1.1-MIT

import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import type { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { IAddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository.interface';
import { IAddressBookRequestsRepository } from '#/modules/spaces/domain/address-books/address-book-requests.repository.interface';
import type { AddressBookItem } from '#/modules/spaces/domain/address-books/entities/address-book-item.entity';
import type { AddressBookRequest } from '#/modules/spaces/domain/address-books/entities/address-book-request.entity';
import { AddressBookItemConflictError } from '#/modules/spaces/domain/address-books/errors/address-book-item-conflict.error';
import {
  assertAdmin,
  assertMember,
} from '#/modules/spaces/domain/space-assert.utils';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import {
  AddressBookRequestItemDto,
  AddressBookRequestsDto,
} from '#/modules/spaces/routes/address-books/entities/address-book-request.dto.entity';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import { UserIdentityResolverService } from '#/modules/users/domain/user-identity-resolver/user-identity-resolver.service';

@Injectable()
export class AddressBookRequestsService {
  private readonly maxPendingRequests: number;

  constructor(
    @Inject(IAddressBookRequestsRepository)
    private readonly requestsRepository: IAddressBookRequestsRepository,
    @Inject(IAddressBookItemsRepository)
    private readonly spaceAddressBookRepository: IAddressBookItemsRepository,
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(ISpacesRepository)
    private readonly spacesRepository: ISpacesRepository,
    @Inject(UserIdentityResolverService)
    private readonly identityResolver: UserIdentityResolverService,
    @Inject(PostgresDatabaseService)
    private readonly postgresDatabaseService: PostgresDatabaseService,
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
  ) {
    this.maxPendingRequests = configurationService.getOrThrow<number>(
      'spaces.addressBookRequests.maxPending',
    );
  }

  public async findPending(
    authPayload: AuthPayload,
    spaceId: Space['id'],
  ): Promise<AddressBookRequestsDto> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);
    const member = await assertMember(this.membersRepository, spaceId, userId);

    const requests =
      member.role === 'ADMIN'
        ? await this.requestsRepository.findBySpaceId({
            spaceId,
            status: 'PENDING',
          })
        : await this.requestsRepository.findBySpaceAndRequester({
            spaceId,
            requestedById: userId,
            status: 'PENDING',
          });

    return this.mapRequests(spaceId, requests);
  }

  public async createRequest(
    authPayload: AuthPayload,
    spaceId: Space['id'],
    item: AddressBookItem,
  ): Promise<AddressBookRequestItemDto> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);
    await assertMember(this.membersRepository, spaceId, userId);

    const pendingCount = await this.requestsRepository.countPending({
      spaceId,
      requestedById: userId,
    });
    if (pendingCount >= this.maxPendingRequests) {
      throw new BadRequestException(
        `You can have at most ${this.maxPendingRequests} pending requests in this workspace.`,
      );
    }

    const request = await this.requestsRepository.create({
      spaceId,
      requestedById: userId,
      item,
    });

    const { data } = await this.mapRequests(spaceId, [request]);
    return data[0];
  }

  public async approve(
    authPayload: AuthPayload,
    spaceId: Space['id'],
    requestId: number,
  ): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);
    await assertAdmin(this.membersRepository, spaceId, userId);

    const request = await this.requestsRepository.findOneOrFail({
      id: requestId,
      spaceId,
    });

    try {
      await this.postgresDatabaseService.transaction((entityManager) =>
        this.claimAndAddContact({ request, userId, spaceId, entityManager }),
      );
    } catch (error) {
      // The transaction rolled back, so the request is still pending
      if (error instanceof AddressBookItemConflictError) {
        throw new AddressBookItemConflictError(
          'A contact with this address was added while this request was being approved. The request is still pending: review it again.',
        );
      }
      throw error;
    }
  }

  public async reject(
    authPayload: AuthPayload,
    spaceId: Space['id'],
    requestId: number,
  ): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);
    await assertAdmin(this.membersRepository, spaceId, userId);

    const rejected = await this.requestsRepository.reject({
      id: requestId,
      spaceId,
      reviewedBy: userId,
    });
    if (!rejected) {
      throw new BadRequestException('Only pending requests can be rejected.');
    }
  }

  private async claimAndAddContact(args: {
    request: AddressBookRequest;
    userId: number;
    spaceId: Space['id'];
    entityManager: EntityManager;
  }): Promise<void> {
    const claimed = await this.requestsRepository.transitionFromPending({
      id: args.request.id,
      spaceId: args.spaceId,
      toStatus: 'APPROVED',
      reviewedBy: args.userId,
      entityManager: args.entityManager,
    });
    if (!claimed) {
      throw new BadRequestException('Only pending requests can be approved.');
    }

    await this.spaceAddressBookRepository.upsertMany({
      userId: args.userId,
      spaceId: args.spaceId,
      addressBookItems: [
        {
          name: args.request.name,
          address: args.request.address,
          chainIds: args.request.chainIds,
        },
      ],
      createdByOverride: args.request.requestedBy.id,
      entityManager: args.entityManager,
    });
  }

  private async mapRequests(
    spaceId: Space['id'],
    requests: Array<AddressBookRequest>,
  ): Promise<AddressBookRequestsDto> {
    const [identityMap, spaceUuid] = await Promise.all([
      this.identityResolver.resolveMany(
        requests.flatMap((r) =>
          r.reviewedBy !== null
            ? [r.requestedBy.id, r.reviewedBy]
            : [r.requestedBy.id],
        ),
      ),
      this.spacesRepository.findUuidById(spaceId),
    ]);

    return {
      spaceUuid,
      data: requests.map((request) => this.toDto(request, identityMap)),
    };
  }

  private toDto(
    request: AddressBookRequest,
    identityMap: Map<number, string>,
  ): AddressBookRequestItemDto {
    return {
      id: request.id,
      name: request.name,
      address: request.address,
      chainIds: request.chainIds,
      requestedBy:
        identityMap.get(request.requestedBy.id) ??
        UserIdentityResolverService.DELETED_USER_LABEL,
      requestedByUserId: request.requestedBy.id,
      reviewedBy:
        request.reviewedBy === null
          ? null
          : (identityMap.get(request.reviewedBy) ??
            UserIdentityResolverService.DELETED_USER_LABEL),
      reviewedByUserId: request.reviewedBy,
      status: request.status,
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    };
  }
}
