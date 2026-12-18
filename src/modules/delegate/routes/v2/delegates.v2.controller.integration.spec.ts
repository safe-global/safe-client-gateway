// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import omit from 'lodash/omit';
import request from 'supertest';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { delegateBuilder } from '#/modules/delegate/domain/entities/__tests__/delegate.builder';
import { createDelegateDtoBuilder } from '#/modules/delegate/routes/entities/__tests__/create-delegate.dto.builder';
import { deleteDelegateV2DtoBuilder } from '#/modules/delegate/routes/v2/entities/__tests__/delete-delegate.v2.dto.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import { rawify } from '#/validation/entities/raw.entity';

describe('Delegates controller', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let networkService: MockedObject<INetworkService>;

  /** Serves {@link chain} and the Safe {@link registration} names, owned by {@link owner}. */
  function mockChainAndSafe(
    chain: Chain,
    registration: { safe: Address | null },
    owner: Address,
  ): void {
    const safe = safeBuilder()
      .with('address', registration.safe as Address)
      .with('owners', [owner])
      .build();
    networkService.get.mockImplementation(({ url }) => {
      switch (url) {
        case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
          return Promise.resolve({ data: rawify(chain), status: 200 });
        case `${chain.transactionService}/api/v1/safes/${safe.address}/`:
          return Promise.resolve({ data: rawify(safe), status: 200 });
        default:
          return Promise.reject(`No matching rule for url: ${url}`);
      }
    });
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    const baseConfig = configuration();

    const testConfiguration: typeof configuration = () => ({
      ...baseConfig,
      features: {
        ...baseConfig.features,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
    });

    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    networkService = moduleFixture.get(NetworkService);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterEach(async () => {
    await app?.close();
  });

  describe('GET delegates for a Safe (v2)', () => {
    it('success', async () => {
      const safe = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().build();
      const delegatesPage = pageBuilder()
        .with('count', 2)
        .with('next', null)
        .with('previous', null)
        .with('results', [
          delegateBuilder().with('safe', safe).build(),
          delegateBuilder().with('safe', safe).build(),
        ])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${chain.transactionService}/api/v2/delegates/`) {
          return Promise.resolve({ data: rawify(delegatesPage), status: 200 });
        }
        return Promise.reject(`No matching rule for url: ${url}`);
      });

      await request(app.getHttpServer())
        .get(`/v2/chains/${chain.chainId}/delegates?safe=${safe}`)
        .expect(200)
        .expect(delegatesPage);
    });

    it('should return a validation error', async () => {
      const safe = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().build();
      const delegatesPage = pageBuilder()
        .with('count', 2)
        .with('next', null)
        .with('previous', null)
        .with('results', [
          delegateBuilder().with('safe', safe).build(),
          { ...delegateBuilder().with('safe', safe).build(), label: true },
        ])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${chain.transactionService}/api/v2/delegates/`) {
          return Promise.resolve({ data: rawify(delegatesPage), status: 200 });
        }
        return Promise.reject(`No matching rule for url: ${url}`);
      });

      await request(app.getHttpServer())
        .get(`/v2/chains/${chain.chainId}/delegates?safe=${safe}`)
        .expect(502)
        .expect({ statusCode: 502, message: 'Bad gateway' });
    });

    it('should return empty result', async () => {
      const safe = faker.finance.ethereumAddress();
      const chain = chainBuilder().build();
      const delegatesPage = pageBuilder()
        .with('count', 0)
        .with('next', null)
        .with('previous', null)
        .with('results', [])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${chain.transactionService}/api/v2/delegates/`) {
          return Promise.resolve({ data: rawify(delegatesPage), status: 200 });
        }
        return Promise.reject(`No matching rule for url: ${url}`);
      });

      await request(app.getHttpServer())
        .get(`/v2/chains/${chain.chainId}/delegates?safe=${safe}`)
        .expect(200)
        .expect(delegatesPage);
    });

    it('should fail with bad request', async () => {
      const chain = chainBuilder().build();

      await request(app.getHttpServer())
        .get(`/v2/chains/${chain.chainId}/delegates`)
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'custom',
          message: 'At least one property is required',
          path: [],
        });
    });
  });

  describe('POST delegates for a Safe', () => {
    it('should not create a delegate whose delegator is not an owner of the Safe', async () => {
      const createDelegateDto = createDelegateDtoBuilder().build();
      const chain = chainBuilder().build();
      mockChainAndSafe(
        chain,
        createDelegateDto,
        getAddress(faker.finance.ethereumAddress()),
      );

      await request(app.getHttpServer())
        .post(`/v2/chains/${chain.chainId}/delegates/`)
        .send(createDelegateDto)
        .expect(422)
        .expect({
          message: 'The delegator is not an owner of the Safe',
          statusCode: 422,
        });

      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('success', async () => {
      const createDelegateDto = createDelegateDtoBuilder().build();
      const chain = chainBuilder().build();
      mockChainAndSafe(chain, createDelegateDto, createDelegateDto.delegator);
      networkService.post.mockImplementation(({ url }) =>
        url === `${chain.transactionService}/api/v2/delegates/`
          ? Promise.resolve({ status: 201, data: rawify({}) })
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .post(`/v2/chains/${chain.chainId}/delegates/`)
        .send(createDelegateDto)
        .expect(200);
    });

    it('should get a validation error', async () => {
      const createDelegateDto = createDelegateDtoBuilder().build();

      await request(app.getHttpServer())
        .post(`/v2/chains/${faker.string.numeric()}/delegates/`)
        .send(omit(createDelegateDto, 'signature'))
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'invalid_type',
          expected: 'string',
          path: ['signature'],
          message: 'Invalid input: expected string, received undefined',
        });
    });

    it('success with null safe', async () => {
      const createDelegateDto = createDelegateDtoBuilder().build();
      createDelegateDto.safe = null;
      const chain = chainBuilder().build();
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : Promise.reject(`No matching rule for url: ${url}`),
      );
      networkService.post.mockImplementation(({ url }) =>
        url === `${chain.transactionService}/api/v2/delegates/`
          ? Promise.resolve({ status: 201, data: rawify({}) })
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .post(`/v2/chains/${chain.chainId}/delegates/`)
        .send(createDelegateDto)
        .expect(200);
    });

    it('should return the tx-service error message', async () => {
      const createDelegateDto = createDelegateDtoBuilder().build();
      const chain = chainBuilder().build();
      mockChainAndSafe(chain, createDelegateDto, createDelegateDto.delegator);
      const transactionServiceUrl = `${chain.transactionService}/api/v2/delegates/`;
      const error = new NetworkResponseError(
        new URL(transactionServiceUrl),
        {
          status: 400,
        } as Response,
        { message: 'Malformed body', status: 400 },
      );
      networkService.post.mockImplementation(({ url }) =>
        url === transactionServiceUrl
          ? Promise.reject(error)
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .post(`/v2/chains/${chain.chainId}/delegates/`)
        .send(createDelegateDto)
        .expect(400)
        .expect({
          message: 'Malformed body',
          code: 400,
        });
    });

    it('should fail with An error occurred', async () => {
      const createDelegateDto = createDelegateDtoBuilder().build();
      const chain = chainBuilder().build();
      mockChainAndSafe(chain, createDelegateDto, createDelegateDto.delegator);
      const transactionServiceUrl = `${chain.transactionService}/api/v2/delegates/`;
      const error = new NetworkResponseError(new URL(transactionServiceUrl), {
        status: 503,
      } as Response);
      networkService.post.mockImplementation(({ url }) =>
        url === transactionServiceUrl
          ? Promise.reject(error)
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .post(`/v2/chains/${chain.chainId}/delegates/`)
        .send(createDelegateDto)
        .expect(503)
        .expect({
          message: 'An error occurred',
          code: 503,
        });
    });
  });

  describe('DELETE delegates for a Safe', () => {
    it('should delete by delegate, delegator and safe', async () => {
      const deleteDelegateV2Dto = deleteDelegateV2DtoBuilder().build();
      const chain = chainBuilder().build();
      const delegateAddress = getAddress(faker.finance.ethereumAddress());
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : Promise.reject(`No matching rule for url: ${url}`),
      );
      networkService.delete.mockImplementation(({ url }) =>
        url ===
        `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`
          ? Promise.resolve({ data: rawify({}), status: 204 })
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .delete(`/v2/chains/${chain.chainId}/delegates/${delegateAddress}`)
        .send(deleteDelegateV2Dto)
        .expect(200);

      expect(networkService.delete).toHaveBeenCalledWith({
        url: `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`,
        data: {
          delegator: deleteDelegateV2Dto.delegator,
          safe: deleteDelegateV2Dto.safe,
          signature: deleteDelegateV2Dto.signature,
        },
      });
    });

    it('should delete by delegate and delegator', async () => {
      const deleteDelegateV2Dto = deleteDelegateV2DtoBuilder()
        .with('safe', null)
        .build();
      const chain = chainBuilder().build();
      const delegateAddress = getAddress(faker.finance.ethereumAddress());
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : Promise.reject(`No matching rule for url: ${url}`),
      );
      networkService.delete.mockImplementation(({ url }) =>
        url ===
        `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`
          ? Promise.resolve({ data: rawify({}), status: 204 })
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .delete(`/v2/chains/${chain.chainId}/delegates/${delegateAddress}`)
        .send(deleteDelegateV2Dto)
        .expect(200);

      expect(networkService.delete).toHaveBeenCalledWith({
        url: `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`,
        data: {
          delegator: deleteDelegateV2Dto.delegator,
          safe: null,
          signature: deleteDelegateV2Dto.signature,
        },
      });
    });

    it('should delete by delegate and safe', async () => {
      const deleteDelegateV2Dto = deleteDelegateV2DtoBuilder()
        .with('delegator', null)
        .build();
      const chain = chainBuilder().build();
      const delegateAddress = getAddress(faker.finance.ethereumAddress());
      const delegatorAddress = getAddress(faker.finance.ethereumAddress());
      const delegatesPage = pageBuilder()
        .with('count', 1)
        .with('next', null)
        .with('previous', null)
        .with('results', [
          delegateBuilder()
            .with('delegate', delegateAddress)
            .with('delegator', delegatorAddress)
            .with('safe', deleteDelegateV2Dto.safe)
            .build(),
        ])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case `${chain.transactionService}/api/v2/delegates/`:
            return Promise.resolve({
              data: rawify(delegatesPage),
              status: 200,
            });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });
      networkService.delete.mockImplementation(({ url }) =>
        url ===
        `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`
          ? Promise.resolve({ data: rawify({}), status: 204 })
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .delete(`/v2/chains/${chain.chainId}/delegates/${delegateAddress}`)
        .send(deleteDelegateV2Dto)
        .expect(200);

      expect(networkService.delete).toHaveBeenCalledWith({
        url: `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`,
        data: {
          delegator: delegatorAddress,
          safe: deleteDelegateV2Dto.safe,
          signature: deleteDelegateV2Dto.signature,
        },
      });
    });

    it('should return the tx-service error message', async () => {
      const delegateAddress = getAddress(faker.finance.ethereumAddress());
      const deleteDelegateV2Dto = deleteDelegateV2DtoBuilder().build();
      const chain = chainBuilder().build();
      const errorMessage = faker.word.words();
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : Promise.reject(`No matching rule for url: ${url}`),
      );
      const transactionServiceUrl = `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`;
      const error = new NetworkResponseError(
        new URL(transactionServiceUrl),
        {
          status: 400,
        } as Response,
        { message: errorMessage, status: 400 },
      );
      networkService.delete.mockImplementation(({ url }) =>
        url === transactionServiceUrl
          ? Promise.reject(error)
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .delete(`/v2/chains/${chain.chainId}/delegates/${delegateAddress}`)
        .send(deleteDelegateV2Dto)
        .expect(400)
        .expect({
          message: errorMessage,
          code: 400,
        });
    });

    it('should fail with An error occurred', async () => {
      const delegateAddress = getAddress(faker.finance.ethereumAddress());
      const deleteDelegateV2Dto = deleteDelegateV2DtoBuilder().build();
      const chain = chainBuilder().build();
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : Promise.reject(`No matching rule for url: ${url}`),
      );
      const transactionServiceUrl = `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`;
      const error = new NetworkResponseError(new URL(transactionServiceUrl), {
        status: 503,
      } as Response);
      networkService.delete.mockImplementation(({ url }) =>
        url ===
        `${chain.transactionService}/api/v2/delegates/${delegateAddress}/`
          ? Promise.reject(error)
          : Promise.reject(`No matching rule for url: ${url}`),
      );

      await request(app.getHttpServer())
        .delete(`/v2/chains/${chain.chainId}/delegates/${delegateAddress}`)
        .send(deleteDelegateV2Dto)
        .expect(503)
        .expect({
          message: 'An error occurred',
          code: 503,
        });
    });

    it('should get a validation error if the signature is not valid', async () => {
      const delegateAddress = getAddress(faker.finance.ethereumAddress());
      const deleteDelegateV2Dto = deleteDelegateV2DtoBuilder().build();
      const chain = chainBuilder().build();

      await request(app.getHttpServer())
        .delete(`/v2/chains/${chain.chainId}/delegates/${delegateAddress}`)
        .send({ ...deleteDelegateV2Dto, signature: faker.number.int() })
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'invalid_type',
          expected: 'string',
          path: ['signature'],
          message: 'Invalid input: expected string, received number',
        });
    });

    it('should get a validation error if both delegator and safe are not defined', async () => {
      const delegateAddress = getAddress(faker.finance.ethereumAddress());
      const deleteDelegateV2Dto = deleteDelegateV2DtoBuilder().build();
      // @ts-expect-error - inferred types don't allow optional fields
      deleteDelegateV2Dto.delegator = undefined;
      // @ts-expect-error - inferred types don't allow optional fields
      deleteDelegateV2Dto.safe = undefined;
      const chain = chainBuilder().build();

      await request(app.getHttpServer())
        .delete(`/v2/chains/${chain.chainId}/delegates/${delegateAddress}`)
        .send(deleteDelegateV2Dto)
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'custom',
          message:
            "At least one of the fields 'safe' or 'delegator' is required",
          path: [],
        });
    });
  });
});
