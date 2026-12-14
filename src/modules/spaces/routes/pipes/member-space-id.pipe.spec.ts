// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { MemberSpaceIdPipe } from '#/modules/spaces/routes/pipes/member-space-id.pipe';
import { INVALID_SPACE_IDENTIFIER_MESSAGE } from '#/routes/common/pipes/space-id.pipe';

const spacesRepositoryMock = {
  findIdByUuid: vi.fn(),
} as MockedObject<ISpacesRepository>;

describe('MemberSpaceIdPipe', () => {
  let pipe: MemberSpaceIdPipe;

  beforeEach(() => {
    vi.resetAllMocks();
    pipe = new MemberSpaceIdPipe(spacesRepositoryMock);
  });

  it('should resolve a UUID to its numeric id', async () => {
    const uuid = faker.string.uuid();
    const id = faker.number.int({ min: 1 });
    spacesRepositoryMock.findIdByUuid.mockResolvedValue(id);

    await expect(pipe.transform(uuid)).resolves.toBe(id);
    expect(spacesRepositoryMock.findIdByUuid).toHaveBeenCalledWith(uuid);
  });

  it('should answer a UUID with no space as the caller not being a member', async () => {
    spacesRepositoryMock.findIdByUuid.mockRejectedValue(
      new NotFoundException(faker.lorem.sentence()),
    );

    await expect(pipe.transform(faker.string.uuid())).rejects.toThrow(
      new HttpExceptionNoLog(
        'User is not a member of this workspace',
        HttpStatus.FORBIDDEN,
      ),
    );
  });

  it('should still reject a malformed identifier with a 400', async () => {
    await expect(pipe.transform(faker.string.alpha())).rejects.toThrow(
      new BadRequestException(INVALID_SPACE_IDENTIFIER_MESSAGE),
    );
    expect(spacesRepositoryMock.findIdByUuid).not.toHaveBeenCalled();
  });

  it('should pass any other failure through', async () => {
    const error = new Error(faker.lorem.sentence());
    spacesRepositoryMock.findIdByUuid.mockRejectedValue(error);

    await expect(pipe.transform(faker.string.uuid())).rejects.toBe(error);
  });
});
