// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { spaceSettingsBuilder } from '#/modules/spaces/domain/entities/__tests__/space-settings.builder';
import type { SpaceSettings } from '#/modules/spaces/domain/entities/space-settings.entity';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { SpaceSettingsService } from '#/modules/spaces/routes/settings/space-settings.service';
import { memberBuilder } from '#/modules/users/datasources/entities/__tests__/member.entity.db.builder';
import type { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';

const spacesRepository = {
  findSettingsById: vi.fn(),
  updateSettings: vi.fn(),
} as MockedObject<ISpacesRepository>;

const membersRepository = {
  findOne: vi.fn(),
} as MockedObject<IMembersRepository>;

describe('SpaceSettingsService', () => {
  const [unsupportedCurrency, ...supportedCurrencies] =
    faker.helpers.uniqueArray(() => spaceSettingsBuilder().build().currency, 4);
  const spaceId = faker.number.int({ min: 1, max: 100_000 });
  const userId = faker.number.int({ min: 1, max: 100_000 });
  const authPayload = new AuthPayload(
    siweAuthPayloadDtoBuilder().with('sub', userId.toString()).build(),
  );
  let service: SpaceSettingsService;

  function supportedSettings(): SpaceSettings {
    return spaceSettingsBuilder()
      .with('currency', faker.helpers.arrayElement(supportedCurrencies))
      .build();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    const configurationService = new FakeConfigurationService();
    configurationService.set(
      'balances.providers.zerion.currencies',
      supportedCurrencies,
    );
    service = new SpaceSettingsService(
      spacesRepository,
      membersRepository,
      configurationService,
    );
  });

  describe('get', () => {
    it('returns the settings to an active member', async () => {
      membersRepository.findOne.mockResolvedValue(
        memberBuilder().with('role', 'MEMBER').build(),
      );
      const settings = supportedSettings();
      spacesRepository.findSettingsById.mockResolvedValue(settings);

      await expect(service.get({ spaceId, authPayload })).resolves.toEqual(
        settings,
      );
      expect(membersRepository.findOne).toHaveBeenCalledWith({
        user: { id: userId },
        space: { id: spaceId },
        status: 'ACTIVE',
      });
    });

    it('rejects a caller who is not an active member', async () => {
      membersRepository.findOne.mockResolvedValue(null);

      await expect(service.get({ spaceId, authPayload })).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not a member of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(spacesRepository.findSettingsById).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('lets an admin change the currency to a supported one', async () => {
      const settings = supportedSettings();
      membersRepository.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').build(),
      );
      spacesRepository.updateSettings.mockResolvedValue(settings);

      await expect(
        service.update({ spaceId, authPayload, settings }),
      ).resolves.toEqual(settings);
      expect(spacesRepository.updateSettings).toHaveBeenCalledWith({
        id: spaceId,
        settings,
        actorUserId: userId,
      });
    });

    it('rejects a caller who is not an active admin', async () => {
      membersRepository.findOne.mockResolvedValue(null);

      await expect(
        service.update({
          spaceId,
          authPayload,
          settings: supportedSettings(),
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not an admin of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(membersRepository.findOne).toHaveBeenCalledWith({
        user: { id: userId },
        space: { id: spaceId },
        status: 'ACTIVE',
        role: 'ADMIN',
      });
      expect(spacesRepository.updateSettings).not.toHaveBeenCalled();
    });

    it('rejects a currency that is not supported with 422', async () => {
      membersRepository.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').build(),
      );

      await expect(
        service.update({
          spaceId,
          authPayload,
          settings: { currency: unsupportedCurrency },
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          `Unsupported currency ${unsupportedCurrency}. ` +
            'Use one of GET /v1/balances/supported-fiat-codes.',
          HttpStatus.UNPROCESSABLE_ENTITY,
        ),
      );
      expect(spacesRepository.updateSettings).not.toHaveBeenCalled();
    });
  });
});
