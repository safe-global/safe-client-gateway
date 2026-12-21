// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import type { ILoggingService } from '#/logging/logging.interface';
import type { ContractsRepository } from '#/modules/contracts/domain/contracts.repository';
import { contractBuilder } from '#/modules/data-decoder/domain/v2/entities/__tests__/contract.builder';
import { tokenBuilder } from '#/modules/tokens/domain/__tests__/token.builder';
import type { TokenRepository } from '#/modules/tokens/domain/token.repository';
import { AddressInfoHelper } from '#/routes/common/address-info/address-info.helper';

describe('AddressInfoHelper', () => {
  let target: AddressInfoHelper;

  const contractsRepository = vi.mocked({
    getContract: vi.fn(),
  } as MockedObject<ContractsRepository>);
  const tokenRepository = vi.mocked({
    getToken: vi.fn(),
  } as MockedObject<TokenRepository>);
  const loggingService = vi.mocked({
    debug: vi.fn(),
  } as MockedObject<ILoggingService>);

  beforeEach(() => {
    vi.resetAllMocks();
    target = new AddressInfoHelper(
      contractsRepository,
      tokenRepository,
      loggingService,
    );
  });

  describe('get', () => {
    it('should return the first source if found', async () => {
      const chainId = faker.string.numeric();
      const contract = contractBuilder()
        .with('displayName', faker.word.sample())
        .build();
      contractsRepository.getContract.mockResolvedValue(contract);

      const result = await target.get(chainId, contract.address, [
        'CONTRACT',
        'TOKEN',
      ]);

      expect(result).toEqual({
        value: contract.address,
        name: contract.displayName,
        logoUri: contract.logoUrl,
      });
      expect(contractsRepository.getContract).toHaveBeenCalledWith({
        chainId,
        contractAddress: contract.address,
      });
    });

    it('should return the next source if the first one fails', async () => {
      const chainId = faker.string.numeric();
      const token = tokenBuilder().build();
      contractsRepository.getContract.mockRejectedValue(new Error('Not found'));
      tokenRepository.getToken.mockResolvedValue(token);

      const result = await target.get(chainId, token.address, [
        'CONTRACT',
        'TOKEN',
      ]);

      expect(result).toEqual({
        value: token.address,
        name: token.name,
        logoUri: token.logoUri,
      });
      expect(contractsRepository.getContract).toHaveBeenCalledWith({
        chainId,
        contractAddress: token.address,
      });
      expect(tokenRepository.getToken).toHaveBeenCalledWith({
        chainId,
        address: token.address,
      });
    });

    it('should fall back to returning the name of contracts if displayName is not available', async () => {
      const chainId = faker.string.numeric();
      const contract = contractBuilder().with('displayName', '').build();
      contractsRepository.getContract.mockResolvedValue(contract);

      const result = await target.get(chainId, contract.address, ['CONTRACT']);

      expect(result).toEqual({
        value: contract.address,
        name: contract.name,
        logoUri: contract.logoUrl,
      });
      expect(contractsRepository.getContract).toHaveBeenCalledWith({
        chainId,
        contractAddress: contract.address,
      });
    });
  });

  describe('createLookups', () => {
    it('isolates the same contract address by chain and reuses destination lookups', async () => {
      const source = contractBuilder().with('chainId', '1').build();
      const destination = contractBuilder()
        .with('chainId', '137')
        .with('address', source.address)
        .build();
      contractsRepository.getContract
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(destination);
      const lookups = target.createLookups(source.chainId);

      const [local, remote, repeated] = await Promise.all([
        lookups.forChain(source.chainId).get(source.address, ['CONTRACT']),
        lookups.forChain(destination.chainId).get(source.address, ['CONTRACT']),
        lookups.forChain(destination.chainId).get(source.address, ['CONTRACT']),
      ]);

      expect(local.logoUri).toBe(source.logoUrl);
      expect(remote.logoUri).toBe(destination.logoUrl);
      expect(repeated).toEqual(remote);
      expect(contractsRepository.getContract).toHaveBeenCalledTimes(2);
      expect(contractsRepository.getContract).toHaveBeenCalledWith({
        chainId: destination.chainId,
        contractAddress: source.address,
      });
    });

    it('should create lookups for the chain', async () => {
      const chainId = faker.string.numeric();
      const token = tokenBuilder().build();
      tokenRepository.getToken.mockResolvedValue(token);

      const lookups = target.createLookups(chainId);
      const result = await lookups.getToken(token.address);

      expect(result).toBe(token);
      expect(tokenRepository.getToken).toHaveBeenCalledWith({
        chainId,
        address: token.address,
      });
    });

    it('should create separate lookups each time', async () => {
      const chainId = faker.string.numeric();
      const token = tokenBuilder().build();
      tokenRepository.getToken.mockResolvedValue(token);

      await target.createLookups(chainId).getToken(token.address);
      await target.createLookups(chainId).getToken(token.address);

      expect(tokenRepository.getToken).toHaveBeenCalledTimes(2);
    });
  });

  // Note: we do not test the intricacies of `get` here as it is covered above
  describe('getOrDefault', () => {
    it('should return a default if no source is found', async () => {
      const chainId = faker.string.numeric();
      const address = getAddress(faker.finance.ethereumAddress());
      contractsRepository.getContract.mockRejectedValue(new Error('Not found'));

      const result = await target.getOrDefault(chainId, address, ['CONTRACT']);

      expect(result).toEqual({
        value: address,
        name: null,
        logoUri: null,
      });
      expect(contractsRepository.getContract).toHaveBeenCalledWith({
        chainId,
        contractAddress: address,
      });
    });
  });

  // Note: we do not test the intricacies of `getOrDefault` here as it is covered above
  describe('getCollection', () => {
    it('should return a collection of addresses', async () => {
      const chainId = faker.string.numeric();
      const contract = contractBuilder().build();
      const token = tokenBuilder().build();
      const address = getAddress(faker.finance.ethereumAddress());
      contractsRepository.getContract
        .mockResolvedValueOnce(contract)
        .mockRejectedValueOnce(new Error('Not found'))
        .mockRejectedValueOnce(new Error('Not found'));
      tokenRepository.getToken
        .mockResolvedValueOnce(token)
        .mockRejectedValueOnce(new Error('Not found'));

      const result = await target.getCollection(
        chainId,
        [contract.address, token.address, address],
        ['CONTRACT', 'TOKEN'],
      );

      expect(result).toEqual([
        {
          value: contract.address,
          name: contract.displayName,
          logoUri: contract.logoUrl,
        },
        {
          value: token.address,
          name: token.name,
          logoUri: token.logoUri,
        },
        {
          value: address,
          name: null,
          logoUri: null,
        },
      ]);
      expect(contractsRepository.getContract).toHaveBeenCalledTimes(3);
      expect(tokenRepository.getToken).toHaveBeenCalledTimes(2);
      expect(contractsRepository.getContract).toHaveBeenNthCalledWith(1, {
        chainId,
        contractAddress: contract.address,
      });
      expect(contractsRepository.getContract).toHaveBeenNthCalledWith(2, {
        chainId,
        contractAddress: token.address,
      });
      expect(contractsRepository.getContract).toHaveBeenNthCalledWith(3, {
        chainId,
        contractAddress: address,
      });
      expect(tokenRepository.getToken).toHaveBeenNthCalledWith(1, {
        chainId,
        address: token.address,
      });
      expect(tokenRepository.getToken).toHaveBeenNthCalledWith(2, {
        chainId,
        address,
      });
    });
  });
});
