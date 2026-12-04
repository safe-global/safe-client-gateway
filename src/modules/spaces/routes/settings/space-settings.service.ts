// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import type { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import type {
  SpaceSettings,
  SpaceSettingsUpdate,
} from '#/modules/spaces/domain/entities/space-settings.entity';
import {
  assertAdmin,
  assertMember,
} from '#/modules/spaces/domain/space-assert.utils';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';

@Injectable()
export class SpaceSettingsService {
  private readonly supportedCurrencies: ReadonlySet<string>;

  public constructor(
    @Inject(ISpacesRepository)
    private readonly spacesRepository: ISpacesRepository,
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
  ) {
    // The list GET /v1/balances/supported-fiat-codes returns.
    this.supportedCurrencies = new Set(
      configurationService.getOrThrow<Array<string>>(
        'balances.providers.zerion.currencies',
      ),
    );
  }

  /**
   * Reads the settings of a Workspace for one of its members.
   *
   * @param args.spaceId - The Workspace ID
   * @param args.authPayload - The caller
   * @returns The settings, with the default of every unset key
   * @throws {HttpExceptionNoLog} 403 when the caller is not an active member
   */
  public async get(args: {
    spaceId: Space['id'];
    authPayload: AuthPayload;
  }): Promise<SpaceSettings> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertMember(this.membersRepository, args.spaceId, userId);
    return await this.spacesRepository.findSettingsById(args.spaceId);
  }

  /**
   * Merges the sent keys into the settings of a Workspace.
   *
   * @param args.spaceId - The Workspace ID
   * @param args.authPayload - The caller, who must be an active admin
   * @param args.settings - The keys to change; absent keys keep their value
   * @returns The settings after the merge
   * @throws {HttpExceptionNoLog} 403 when the caller is not an active admin
   * @throws {HttpExceptionNoLog} 422 when the currency is not supported
   */
  public async update(args: {
    spaceId: Space['id'];
    authPayload: AuthPayload;
    settings: SpaceSettingsUpdate;
  }): Promise<SpaceSettings> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertAdmin(this.membersRepository, args.spaceId, userId);
    const { currency } = args.settings;
    if (currency !== undefined && !this.supportedCurrencies.has(currency)) {
      throw new HttpExceptionNoLog(
        `Unsupported currency ${currency}. ` +
          'Use one of GET /v1/balances/supported-fiat-codes.',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    return await this.spacesRepository.updateSettings({
      id: args.spaceId,
      settings: args.settings,
      actorUserId: userId,
    });
  }
}
