// SPDX-License-Identifier: FSL-1.1-MIT

import { Inject } from '@nestjs/common';
import { In } from 'typeorm';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import type { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import type { SpaceSetupStatus } from '#/modules/spaces/domain/setup/entities/space-setup.entity';
import { ISpaceSetupsRepository } from '#/modules/spaces/domain/setup/space-setups.repository.interface';
import {
  assertAdmin,
  assertMemberOrInvitee,
  notAMemberError,
} from '#/modules/spaces/domain/space-assert.utils';
import { activateSpaceCreator } from '#/modules/spaces/domain/space-creator.utils';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import type { CreateSpaceResponse } from '#/modules/spaces/routes/entities/create-space.dto.entity';
import type { GetSpaceResponse } from '#/modules/spaces/routes/entities/get-space.dto.entity';
import {
  SPACE_SETUP_STATUS_DTO,
  type SpaceSetupStatusDto,
} from '#/modules/spaces/routes/entities/space-setup.dto.entity';
import type {
  UpdateSpaceDto,
  UpdateSpaceResponse,
} from '#/modules/spaces/routes/entities/update-space.dto.entity';
import type { Member } from '#/modules/users/domain/entities/member.entity';
import { MemberEncryptionService } from '#/modules/users/domain/members/member-encryption.service';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import { activeOrPendingMemberWhere } from '#/modules/users/domain/members/utils/members.utils';
import { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import { WalletEncryptionService } from '#/modules/wallets/domain/wallet-encryption.service';
import { IWalletsRepository } from '#/modules/wallets/domain/wallets.repository.interface';

export class SpacesService {
  public constructor(
    @Inject(IUsersRepository)
    private readonly usersRepository: IUsersRepository,
    @Inject(ISpacesRepository)
    private readonly spacesRepository: ISpacesRepository,
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(ISpaceSafesRepository)
    private readonly spaceSafesRepository: ISpaceSafesRepository,
    @Inject(IWalletsRepository)
    private readonly walletsRepository: IWalletsRepository,
    private readonly walletEncryptionService: WalletEncryptionService,
    @Inject(SpaceEncryptionService)
    private readonly spaceEncryptionService: SpaceEncryptionService,
    @Inject(MemberEncryptionService)
    private readonly memberEncryptionService: MemberEncryptionService,
    @Inject(ISpaceSetupsRepository)
    private readonly spaceSetupsRepository: ISpaceSetupsRepository,
  ) {}

  public async create(args: {
    name: Space['name'];
    status: Space['status'];
    authPayload: AuthPayload;
  }): Promise<CreateSpaceResponse> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await activateSpaceCreator(this.usersRepository, userId);

    const space = await this.spacesRepository.create({ userId, ...args });
    return { uuid: space.uuid, name: space.name };
  }

  public async getActiveOrInvitedSpaces(
    authPayload: AuthPayload,
  ): Promise<Array<GetSpaceResponse>> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);

    const members = await this.membersRepository.find({
      where: activeOrPendingMemberWhere<Member>(() => ({
        user: { id: userId },
      })),
      relations: { space: true },
    });
    if (members.length === 0) {
      return [];
    }
    return await this.toSpaceResponses(
      userId,
      new Map(members.map((member) => [member.space.id, member.status])),
    );
  }

  public async getActiveOrInvitedSpace(
    id: Space['id'],
    authPayload: AuthPayload,
  ): Promise<GetSpaceResponse> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);
    const member = await assertMemberOrInvitee(
      this.membersRepository,
      id,
      userId,
    );

    const [space] = await this.toSpaceResponses(
      userId,
      new Map([[id, member.status]]),
    );
    // The space was deleted after the membership check.
    if (!space) {
      throw notAMemberError();
    }
    return space;
  }

  private async toSpaceResponses(
    userId: number,
    callerStatusBySpace: Map<Space['id'], Member['status']>,
  ): Promise<Array<GetSpaceResponse>> {
    const spaces = await this.spacesRepository.find({
      where: { id: In([...callerStatusBySpace.keys()]) },
      select: {
        id: true,
        uuid: true,
        name: true,
        experimentalFeatures: true,
        members: {
          role: true,
          name: true,
          invitedBy: true,
          inviteExpiresAt: true,
          status: true,
          user: { id: true },
        },
      },
      relations: { members: { user: true } },
    });

    // Seats, not rows: the repository owns what makes two rows one Safe.
    const spaceIds = spaces.map((space) => space.id);
    const [invitedByNames, decryptedSpaces, seatsBySpace, setupStatusBySpace] =
      await Promise.all([
        this.resolveInvitedByNames(spaces),
        this.spaceEncryptionService.decryptSpaces(spaces),
        this.spaceSafesRepository.countSeatsBySpaceIds(spaceIds),
        this.spaceSetupsRepository.findStatusesBySpaceIds(spaceIds),
      ]);

    return await Promise.all(
      decryptedSpaces.map(async (space) => {
        const memberUserIds = new Set(
          space.members.map((member) => member.user.id),
        );

        const callerIsActive = callerStatusBySpace.get(space.id) === 'ACTIVE';
        const visibleMembers = callerIsActive
          ? space.members
          : space.members.filter((member) => member.user.id === userId);

        return {
          uuid: space.uuid,
          name: space.name,
          experimentalFeatures: space.experimentalFeatures,
          members: await Promise.all(
            visibleMembers.map(async (member) => ({
              ...member,
              name: await this.memberEncryptionService.decryptName(
                space.id,
                member.name,
              ),
              ...(member.status === 'INVITED' &&
                member.invitedBy != null &&
                memberUserIds.has(member.invitedBy) &&
                invitedByNames.has(member.invitedBy) && {
                  invitedByName: invitedByNames.get(member.invitedBy),
                }),
            })),
          ),
          memberCount: space.members.filter(
            (member) => member.status === 'ACTIVE',
          ).length,
          safeCount: seatsBySpace.get(space.id) ?? 0,
          setupStatus: this.toSetupStatusDto(setupStatusBySpace.get(space.id)),
        };
      }),
    );
  }

  private toSetupStatusDto(
    status: keyof typeof SpaceSetupStatus | undefined,
  ): SpaceSetupStatusDto | null {
    return status ? SPACE_SETUP_STATUS_DTO[status] : null;
  }

  public async update(args: {
    id: Space['id'];
    updatePayload: UpdateSpaceDto;
    authPayload: AuthPayload;
  }): Promise<UpdateSpaceResponse> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertAdmin(this.membersRepository, args.id, userId);

    return await this.spacesRepository.update({
      id: args.id,
      updatePayload: args.updatePayload,
      actorUserId: userId,
    });
  }

  /**
   * Resolves display names for valid inviters only:
   * - invited member has invitedBy set
   * - inviter is still a member of the same space
   *
   * Wallet address is preferred over email.
   *
   * Note: the returned map is keyed by user ID across all spaces. Callers must
   * re-check per-space membership before applying a name, since the same user
   * may be a valid inviter in one space and not a member of another.
   */
  private async resolveInvitedByNames(
    spaces: Array<Space>,
  ): Promise<Map<number, string>> {
    const userIds = Array.from(
      new Set(
        spaces.flatMap((space) => {
          const memberUserIds = new Set(
            space.members.map((member) => member.user.id),
          );

          return space.members.flatMap((member): Array<number> => {
            return member.status === 'INVITED' &&
              member.invitedBy != null &&
              memberUserIds.has(member.invitedBy)
              ? [member.invitedBy]
              : [];
          });
        }),
      ),
    );

    if (!userIds.length) {
      return new Map();
    }
    const result = new Map<number, string>();

    // Batch 1: resolve via wallets (preferred)
    const wallets = await this.walletsRepository.find({
      where: { user: { id: In(userIds) } },
      select: { address: true, user: { id: true } },
      relations: { user: true },
    });
    for (const wallet of wallets) {
      if (!result.has(wallet.user.id)) {
        result.set(
          wallet.user.id,
          await this.walletEncryptionService.decryptAddress(
            wallet.user.id,
            wallet.address,
          ),
        );
      }
    }

    // Batch 2: resolve remaining via email (OIDC-only users)
    const unresolvedIds = userIds.filter((id) => !result.has(id));
    const emails = await this.usersRepository.findEmailsByIds(unresolvedIds);
    return new Map([...result, ...(emails ?? [])]);
  }

  public async delete(args: {
    id: Space['id'];
    authPayload: AuthPayload;
  }): ReturnType<ISpacesRepository['delete']> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertAdmin(this.membersRepository, args.id, userId);

    return await this.spacesRepository.delete({
      id: args.id,
      actorUserId: userId,
    });
  }
}
