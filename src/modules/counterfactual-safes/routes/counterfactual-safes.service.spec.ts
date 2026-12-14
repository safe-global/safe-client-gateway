// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import {
  ConflictException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { ICounterfactualSafesRepository } from '#/modules/counterfactual-safes/domain/counterfactual-safes.repository.interface';
import { CounterfactualSafesService } from '#/modules/counterfactual-safes/routes/counterfactual-safes.service';
import { createCounterfactualSafeDtoBuilder } from '#/modules/counterfactual-safes/routes/entities/__tests__/create-counterfactual-safe.dto.builder';
import type { CreateCounterfactualSafeDto } from '#/modules/counterfactual-safes/routes/entities/create-counterfactual-safe.dto.entity';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

const mockCounterfactualSafesRepository = vi.mocked({
  create: vi.fn(),
} as MockedObject<ICounterfactualSafesRepository>);

const mockSafeRepository = vi.mocked({
  isSafe: vi.fn(),
} as MockedObject<ISafeRepository>);

const mockLoggingService = {
  info: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

describe('CounterfactualSafesService', () => {
  let target: CounterfactualSafesService;

  beforeEach(() => {
    vi.resetAllMocks();
    target = new CounterfactualSafesService(
      mockCounterfactualSafesRepository,
      mockSafeRepository,
      mockLoggingService,
    );
  });

  const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());

  describe('create', () => {
    it('persists when no safe in the batch is deployed', async () => {
      const payload = [
        createCounterfactualSafeDtoBuilder().build(),
        createCounterfactualSafeDtoBuilder().build(),
      ];
      mockSafeRepository.isSafe.mockResolvedValue(false);

      await target.create({ authPayload, payload });

      expect(mockCounterfactualSafesRepository.create).toHaveBeenCalledTimes(1);
    });

    it('rejects the whole request when any safe is already deployed', async () => {
      const deployed = createCounterfactualSafeDtoBuilder().build();
      const undeployed = createCounterfactualSafeDtoBuilder().build();
      mockSafeRepository.isSafe.mockImplementation(
        async ({ address }) => address === deployed.address,
      );

      await expect(
        target.create({ authPayload, payload: [undeployed, deployed] }),
      ).rejects.toThrow(ConflictException);
      expect(mockCounterfactualSafesRepository.create).not.toHaveBeenCalled();
    });

    it('rejects with 503 and logs when the deployment check errors', async () => {
      const payload = [createCounterfactualSafeDtoBuilder().build()];
      const errorMessage = faker.lorem.sentence();
      mockSafeRepository.isSafe.mockRejectedValue(new Error(errorMessage));

      await expect(target.create({ authPayload, payload })).rejects.toThrow(
        ServiceUnavailableException,
      );

      expect(mockCounterfactualSafesRepository.create).not.toHaveBeenCalled();
      expect(mockLoggingService.warn).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          chainId: payload[0].chainId,
          address: payload[0].address,
          error: errorMessage,
        }),
      );
    });

    it('passes through a not-found error for an unknown chain', async () => {
      const payload = [createCounterfactualSafeDtoBuilder().build()];
      const error = new DataSourceError(
        faker.lorem.sentence(),
        HttpStatus.NOT_FOUND,
      );
      mockSafeRepository.isSafe.mockRejectedValue(error);

      await expect(target.create({ authPayload, payload })).rejects.toBe(error);

      expect(mockCounterfactualSafesRepository.create).not.toHaveBeenCalled();
      expect(mockLoggingService.warn).not.toHaveBeenCalled();
    });

    it('persists the creation parameters of the address', async () => {
      const dto = createCounterfactualSafeDtoBuilder().build();
      mockSafeRepository.isSafe.mockResolvedValue(false);

      await target.create({ authPayload, payload: [dto] });

      expect(mockCounterfactualSafesRepository.create).toHaveBeenCalledWith({
        creatorId: Number(authPayload.sub),
        payload: [
          {
            chainId: dto.chainId,
            address: dto.address,
            factoryAddress: dto.factoryAddress,
            masterCopy: dto.masterCopy,
            saltNonce: dto.saltNonce,
            safeVersion: dto.safeVersion,
            threshold: dto.threshold,
            owners: dto.owners,
            fallbackHandler: dto.fallbackHandler,
            setupTo: dto.to,
            setupData: dto.data,
            paymentToken: dto.paymentToken,
            payment: dto.payment,
            paymentReceiver: dto.paymentReceiver,
          },
        ],
      });
    });

    it.each([
      {
        name: 'the address is not the one the parameters deploy to',
        dto: (): CreateCounterfactualSafeDto =>
          createCounterfactualSafeDtoBuilder()
            .with('address', getAddress(faker.finance.ethereumAddress()))
            .build(),
      },
      {
        name: 'the owners differ from the ones the address was predicted for',
        dto: (): CreateCounterfactualSafeDto =>
          createCounterfactualSafeDtoBuilder()
            .with('owners', [getAddress(faker.finance.ethereumAddress())])
            .build(),
      },
      {
        name: 'the proxy factory is not an official deployment',
        dto: (): CreateCounterfactualSafeDto =>
          createCounterfactualSafeDtoBuilder()
            .with('factoryAddress', getAddress(faker.finance.ethereumAddress()))
            .build(),
      },
    ])('rejects the whole request with 422 when $name', async ({ dto }) => {
      const payload = [createCounterfactualSafeDtoBuilder().build(), dto()];
      mockSafeRepository.isSafe.mockResolvedValue(false);

      const result = target.create({ authPayload, payload });

      await expect(result).rejects.toThrow(HttpExceptionNoLog);
      await expect(result).rejects.toMatchObject({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
      });
      expect(mockSafeRepository.isSafe).not.toHaveBeenCalled();
      expect(mockCounterfactualSafesRepository.create).not.toHaveBeenCalled();
    });
  });
});
