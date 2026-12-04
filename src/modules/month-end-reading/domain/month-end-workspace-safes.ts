// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type {
  MonthEndBalanceRow,
  MonthEndSafeIdentity,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { IAddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository.interface';
import type { AddressBookDbItem } from '#/modules/spaces/domain/address-books/entities/address-book-item.db.entity';
import { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';

function findSafeName(
  items: Array<AddressBookDbItem>,
  safe: Pick<MonthEndSafeIdentity, 'chainId' | 'address'>,
): string | null {
  const item = items.find(
    ({ address, chainIds }) =>
      address.toLowerCase() === safe.address.toLowerCase() &&
      chainIds.includes(safe.chainId),
  );
  return item?.name ?? null;
}

/** What a month end of a Workspace holds before any Safe is read. */
@Injectable()
export class MonthEndWorkspaceSafes {
  constructor(
    @Inject(ISpacesRepository)
    private readonly spacesRepository: ISpacesRepository,
    @Inject(ISpaceSafesRepository)
    private readonly spaceSafesRepository: ISpaceSafesRepository,
    @Inject(IAddressBookItemsRepository)
    private readonly addressBookItemsRepository: IAddressBookItemsRepository,
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
  ) {}

  /**
   * The Workspace currency and its Safes on mainnets, with their address book
   * names.
   *
   * @throws when a chain cannot be read, so no Safe is left out by mistake
   */
  public async find(spaceId: MonthEndBalanceRow['spaceId']): Promise<{
    fiatCode: string;
    safes: Array<MonthEndSafeIdentity>;
  }> {
    const [settings, safes, addressBook] = await Promise.all([
      this.spacesRepository.findSettingsById(spaceId),
      this.spaceSafesRepository.findBySpaceId(spaceId),
      this.addressBookItemsRepository.findAllBySpaceId(spaceId),
    ]);
    const mainnetSafes = await this.withoutTestnets(safes);
    return {
      fiatCode: settings.currency,
      safes: mainnetSafes.map((safe) => ({
        chainId: safe.chainId,
        address: safe.address,
        name: findSafeName(addressBook, safe),
      })),
    };
  }

  private async withoutTestnets<
    T extends Pick<MonthEndSafeIdentity, 'chainId'>,
  >(safes: Array<T>): Promise<Array<T>> {
    const chainIds = [...new Set(safes.map(({ chainId }) => chainId))];
    const chains = await Promise.all(
      chainIds.map((chainId) => this.chainsRepository.getChain(chainId)),
    );
    const mainnets = new Set(
      chains.filter((chain) => !chain.isTestnet).map((chain) => chain.chainId),
    );
    return safes.filter((safe) => mainnets.has(safe.chainId));
  }
}
