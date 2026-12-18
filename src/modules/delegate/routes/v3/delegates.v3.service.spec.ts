// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IDelegatesV3Repository } from '#/modules/delegate/domain/v3/delegates.v3.repository.interface';
import { createDelegateDtoBuilder } from '#/modules/delegate/routes/entities/__tests__/create-delegate.dto.builder';
import { DelegatorVerifierHelper } from '#/modules/delegate/routes/helpers/delegator-verifier.helper';
import { DelegatesV3Service } from '#/modules/delegate/routes/v3/delegates.v3.service';
import { updateDelegateV3DtoBuilder } from '#/modules/delegate/routes/v3/entities/__tests__/update-delegate.v3.dto.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

const mockRepository = {
  postDelegate: vi.fn(),
  updateDelegate: vi.fn(),
} as MockedObject<IDelegatesV3Repository>;
const mockSafeRepository = {
  getSafe: vi.fn(),
} as MockedObject<ISafeRepository>;
const mockLoggingService = {
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

describe('DelegatesV3Service', () => {
  const chainId = faker.string.numeric();
  const notAnOwner = new HttpExceptionNoLog(
    'The delegator is not an owner of the Safe',
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
  let target: DelegatesV3Service;

  function withOwners(owners: Array<Address>): void {
    mockSafeRepository.getSafe.mockResolvedValue(
      safeBuilder().with('owners', owners).build(),
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    target = new DelegatesV3Service(
      mockRepository,
      new DelegatorVerifierHelper(mockSafeRepository),
      mockLoggingService,
    );
  });

  describe.each([
    {
      name: 'postDelegate',
      dtoBuilder: createDelegateDtoBuilder,
      write: mockRepository.postDelegate,
      act: (
        dto: ReturnType<ReturnType<typeof createDelegateDtoBuilder>['build']>,
      ) => target.postDelegate({ chainId, createDelegateDto: dto }),
    },
    {
      name: 'updateDelegate',
      dtoBuilder: updateDelegateV3DtoBuilder,
      write: mockRepository.updateDelegate,
      act: (
        dto: ReturnType<ReturnType<typeof updateDelegateV3DtoBuilder>['build']>,
      ) => target.updateDelegate({ chainId, updateDelegateV3Dto: dto }),
    },
  ])('$name', ({ dtoBuilder, write, act }) => {
    it('should write a registration whose delegator owns the Safe', async () => {
      const dto = dtoBuilder().build();
      withOwners([getAddress(faker.finance.ethereumAddress()), dto.delegator]);

      await act(dto);

      expect(mockSafeRepository.getSafe).toHaveBeenCalledWith({
        chainId,
        address: dto.safe,
      });
      expect(write).toHaveBeenCalledWith({
        chainId,
        safeAddress: dto.safe,
        delegate: dto.delegate,
        delegator: dto.delegator,
        signature: dto.signature,
        label: dto.label,
      });
    });

    it('should reject a registration whose delegator does not own the Safe', async () => {
      const dto = dtoBuilder().build();
      withOwners([getAddress(faker.finance.ethereumAddress())]);

      await expect(act(dto)).rejects.toThrow(notAnOwner);

      expect(write).not.toHaveBeenCalled();
    });

    it('should reject a registration when the delegate, not the delegator, owns the Safe', async () => {
      const dto = dtoBuilder().build();
      withOwners([dto.delegate]);

      await expect(act(dto)).rejects.toThrow(notAnOwner);

      expect(write).not.toHaveBeenCalled();
    });

    it('should not write when the Safe cannot be read', async () => {
      const dto = dtoBuilder().build();
      const error = new Error(faker.lorem.sentence());
      mockSafeRepository.getSafe.mockRejectedValue(error);

      await expect(act(dto)).rejects.toThrow(error);

      expect(write).not.toHaveBeenCalled();
    });

    it('should write a registration that names no Safe without reading one', async () => {
      const dto = dtoBuilder().with('safe', null).build();

      await act(dto);

      expect(mockSafeRepository.getSafe).not.toHaveBeenCalled();
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({ safeAddress: null }),
      );
    });
  });
});
