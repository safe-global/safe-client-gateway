// SPDX-License-Identifier: FSL-1.1-MIT
import { getChainAddressKey } from '#/domain/common/utils/chain-address-key';
import {
  MonthEndBalanceState,
  type MonthEndHolding,
  type MonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { isReadSafe } from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';
import {
  subtractDecimalStrings,
  sumDecimalStrings,
  sumDecimalStringsBy,
} from '#/modules/portfolio/domain/portfolio-totals';
import type { AssetGroups } from '#/modules/reports/domain/asset-groups';
import {
  type AssetBreakdown,
  type NetworkBreakdown,
  type ReportBreakdown,
  ReportSafeStatus,
  type SafeBreakdown,
} from '#/modules/reports/domain/entities/report.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';
import { toReportSafe } from '#/modules/reports/domain/report-safes';

/**
 * Two periods are comparable only when both are complete and in one
 * currency: a change that includes an unread Safe, or two currencies, would
 * be wrong.
 */
export function isComparable<
  T extends Pick<ReportSnapshot, 'state' | 'fiatCode'>,
>(
  current: Pick<ReportSnapshot, 'state' | 'fiatCode'>,
  previous: T | null,
): previous is T {
  return (
    previous !== null &&
    current.state === MonthEndBalanceState.Complete &&
    previous.state === MonthEndBalanceState.Complete &&
    current.fiatCode === previous.fiatCode
  );
}

/** The change of the totals, or null when the periods are not comparable. */
export function getTotalChange(
  current: Pick<ReportSnapshot, 'state' | 'fiatCode' | 'total'>,
  previous: Pick<ReportSnapshot, 'state' | 'fiatCode' | 'total'> | null,
): string | null {
  if (!isComparable(current, previous)) {
    return null;
  }
  return subtractDecimalStrings(current.total ?? '0', previous.total ?? '0');
}

function readHoldings(safes: Array<MonthEndSafe>): Array<MonthEndHolding> {
  return safes.flatMap((safe) => (isReadSafe(safe) ? safe.holdings : []));
}

/**
 * Every Safe of the period, then every Safe of the period before that left
 * the Workspace, at 0, so the changes add up to the change of the total.
 */
function bySafe(
  current: ReportSnapshot,
  previous: ReportSnapshot | null,
): Array<SafeBreakdown> {
  const previousSafes = new Map(
    (previous?.safes ?? []).map((safe) => [getChainAddressKey(safe), safe]),
  );
  const currentKeys = new Set(current.safes.map(getChainAddressKey));
  const lines = current.safes.map((safe): SafeBreakdown => {
    const line = toReportSafe(safe);
    const before = previousSafes.get(getChainAddressKey(safe));
    return {
      ...line,
      change: getSafeChange({ previous, total: line.total, before }),
    };
  });
  const removed = [...previousSafes.values()]
    .filter((safe) => !currentKeys.has(getChainAddressKey(safe)))
    .map(
      (safe): SafeBreakdown => ({
        ...toReportSafe(safe),
        status: ReportSafeStatus.Removed,
        source: null,
        fetchedAt: null,
        total: '0',
        change: getSafeChange({ previous, total: '0', before: safe }),
      }),
    );
  return [...lines, ...removed];
}

/** A Safe new in the period starts from 0. */
function getSafeChange(args: {
  previous: ReportSnapshot | null;
  total: string | null;
  before: MonthEndSafe | undefined;
}): string | null {
  if (args.previous === null || args.total === null) {
    return null;
  }
  const previousTotal =
    args.before && isReadSafe(args.before) ? args.before.total : '0';
  return subtractDecimalStrings(args.total, previousTotal);
}

function sumByChain(holdings: Array<MonthEndHolding>): Map<string, string> {
  return sumDecimalStringsBy({
    items: holdings,
    getGroup: (holding) => holding.chainId,
    getValue: (holding) => holding.value ?? undefined,
  });
}

function byNetwork(
  current: ReportSnapshot,
  previous: ReportSnapshot | null,
): Array<NetworkBreakdown> {
  const currentTotals = sumByChain(readHoldings(current.safes));
  const previousTotals = sumByChain(readHoldings(previous?.safes ?? []));
  const chainIds = new Set([...currentTotals.keys(), ...previousTotals.keys()]);
  return [...chainIds].map((chainId) => {
    const total = currentTotals.get(chainId) ?? '0';
    return {
      chainId,
      total,
      change: previous
        ? subtractDecimalStrings(total, previousTotals.get(chainId) ?? '0')
        : null,
    };
  });
}

type AssetTotals = Omit<AssetBreakdown, 'quantityChange' | 'valueChange'>;

/** A value missing on one side does not hide the other. */
function addNullable(a: string | null, b: string | null): string | null {
  if (a === null) {
    return b;
  }
  return b === null ? a : sumDecimalStrings([a, b]);
}

/** A holding matches by its asset, type and protocol across networks. */
function sumByAsset(
  holdings: Array<MonthEndHolding>,
  assetGroups: AssetGroups,
): Map<string, AssetTotals> {
  const assets = new Map<string, AssetTotals>();
  for (const holding of holdings) {
    const assetId = assetGroups.getAssetId(holding);
    const key = `${assetId}|${holding.type}|${holding.protocol ?? ''}`;
    const asset = assets.get(key);
    assets.set(key, {
      assetId,
      symbol: asset?.symbol ?? holding.symbol,
      name: asset?.name ?? holding.name,
      type: holding.type,
      protocol: holding.protocol,
      chainIds: [...new Set([...(asset?.chainIds ?? []), holding.chainId])],
      quantity: sumDecimalStrings([asset?.quantity, holding.quantity]),
      value: addNullable(asset?.value ?? null, holding.value),
    });
  }
  return assets;
}

function withChanges(
  asset: AssetTotals,
  before: AssetTotals | undefined,
  previous: ReportSnapshot | null,
): AssetBreakdown {
  return {
    ...asset,
    quantityChange: previous
      ? subtractDecimalStrings(asset.quantity, before?.quantity ?? '0')
      : null,
    valueChange: previous
      ? subtractDecimalStrings(asset.value ?? '0', before?.value ?? '0')
      : null,
  };
}

function byAsset(args: {
  current: ReportSnapshot;
  previous: ReportSnapshot | null;
  assetGroups: AssetGroups;
}): Array<AssetBreakdown> {
  const { previous, assetGroups } = args;
  const currentAssets = sumByAsset(
    readHoldings(args.current.safes),
    assetGroups,
  );
  const previousAssets = sumByAsset(
    readHoldings(previous?.safes ?? []),
    assetGroups,
  );
  const held = [...currentAssets].map(([key, asset]) =>
    withChanges(asset, previousAssets.get(key), previous),
  );
  const gone = previous
    ? [...previousAssets]
        .filter(([key]) => !currentAssets.has(key))
        .map(([, before]) =>
          withChanges(
            { ...before, quantity: '0', value: '0' },
            before,
            previous,
          ),
        )
    : [];
  return [...held, ...gone];
}

/**
 * The opened period: totals by Safe, by network and by asset. Changes are
 * set only when the periods are comparable; an item new in the period starts
 * from 0, and one gone from it is listed at 0.
 *
 * @param args.current - The opened period
 * @param args.previous - The period it is compared with, or null
 * @param args.assetGroups - Which tokens are one asset across networks
 */
export function buildReportBreakdown(args: {
  current: ReportSnapshot;
  previous: ReportSnapshot | null;
  assetGroups: AssetGroups;
}): ReportBreakdown {
  const comparable = isComparable(args.current, args.previous);
  const previous = comparable ? args.previous : null;
  return {
    comparable,
    bySafe: bySafe(args.current, previous),
    byNetwork: byNetwork(args.current, previous),
    byAsset: byAsset({
      current: args.current,
      previous,
      assetGroups: args.assetGroups,
    }),
  };
}
