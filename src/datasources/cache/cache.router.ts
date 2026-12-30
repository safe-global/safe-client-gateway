// SPDX-License-Identifier: FSL-1.1-MIT
import crypto from 'node:crypto';
import type { Address, Hash } from 'viem';
import type { SubscriptionStatusFilter } from '#/datasources/billing-api/entities/subscription.entity';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import type { BaseDataDecoded } from '#/modules/data-decoder/domain/v2/entities/data-decoded.entity';
import { Origin } from '#/modules/fees/domain/entities/origin.entity';
import type { ExtractedContract } from '#/modules/safe-shield/entities/extracted-contract.entity';
import type { TransactionInfo } from '#/modules/transactions/routes/entities/transaction-info.entity';

export class CacheRouter {
  private static readonly ACCOUNT_DATA_SETTINGS_KEY = 'account_data_settings';
  private static readonly ACCOUNT_DATA_TYPES_KEY = 'account_data_types';
  private static readonly ACCOUNT_KEY = 'account';
  private static readonly ALL_TRANSACTIONS_KEY = 'all_transactions';
  private static readonly AUTH_NONCE_KEY = 'auth_nonce';
  private static readonly AUTH0_MANAGEMENT_API_TOKEN_KEY =
    'auth0_management_api_token';
  private static readonly BACKBONE_KEY = 'backbone';
  private static readonly BRIDGE_CHAINS_KEY = 'bridge_chains';
  private static readonly CHAIN_KEY = 'chain';
  private static readonly CHAINS_KEY = 'chains';
  private static readonly CONTRACTS_KEY = 'contracts';
  private static readonly COUNTERFACTUAL_SAFE_KEY = 'counterfactual_safe';
  private static readonly COUNTERFACTUAL_SAFES_KEY = 'counterfactual_safes';
  private static readonly CREATION_TRANSACTION_KEY = 'creation_transaction';
  private static readonly DECODED_DATA_KEY = 'decoded_data_v2';
  private static readonly DELEGATES_KEY = 'delegates';
  private static readonly FIREBASE_OAUTH2_TOKEN_KEY = 'firebase_oauth2_token';
  private static readonly GAS_TOKENS_KEY = 'gas_tokens';
  private static readonly INCOMING_TRANSFERS_KEY = 'incoming_transfers';
  private static readonly INDEXING_KEY = 'indexing';
  private static readonly MALICIOUS_ADDRESS_SCAN_KEY = 'malicious_address_scan';
  private static readonly MODULE_TRANSACTION_KEY = 'module_transaction';
  private static readonly MODULE_TRANSACTIONS_KEY = 'module_transactions';
  private static readonly MULTISIG_TRANSACTION_KEY = 'multisig_transaction';
  private static readonly MULTISIG_TRANSACTIONS_KEY = 'multisig_transactions';
  private static readonly SAFE_QUEUE_DELEGATES_KEY = 'safe_queue_delegates';
  private static readonly SAFE_QUEUE_MESSAGE_KEY = 'safe_queue_message';
  private static readonly SAFE_QUEUE_MESSAGES_KEY = 'safe_queue_messages';
  private static readonly SAFE_QUEUE_MULTISIG_TRANSACTION_KEY =
    'safe_queue_multisig_transaction';
  private static readonly SAFE_QUEUE_MULTISIG_TRANSACTIONS_KEY =
    'safe_queue_multisig_transactions';
  private static readonly NATIVE_COIN_PRICE_KEY = 'native_coin_price';
  private static readonly OWNERS_SAFE_KEY = 'owner_safes';
  private static readonly BILLING_PAYMENT_LINKS_KEY = 'billing_payment_links';
  private static readonly BILLING_PLAN_KEY = 'billing_plan';
  private static readonly BILLING_SUBSCRIPTIONS_KEY = 'billing_subscriptions';
  private static readonly RATE_LIMIT_KEY = 'rate_limit';
  private static readonly POLICY_INDEXER_STATE_KEY = 'policy_indexer_state';
  private static readonly RELAY_KEY = 'relay';
  private static readonly RELAY_CREATION_KEY = 'relay_creation';
  private static readonly RELAY_IN_PROGRESS_KEY = 'relay_in_progress';
  private static readonly SPONSORED_RELAYS_KEY = 'sponsored_relays';
  private static readonly RPC_REQUESTS_KEY = 'rpc_requests';
  private static readonly SAFE_APPS_KEY = 'safe_apps';
  private static readonly SAFE_BALANCES_KEY = 'safe_balances';
  private static readonly SAFE_COLLECTIBLES_KEY = 'safe_collectibles';
  private static readonly SAFE_EXISTS_KEY = 'safe_exists';
  private static readonly SAFE_FIAT_CODES_KEY = 'safe_fiat_codes';
  private static readonly SAFE_KEY = 'safe';
  private static readonly SINGLETONS_KEY = 'singletons';
  private static readonly SPACE_ENTITLEMENTS_KEY = 'space_entitlements';
  private static readonly SPACE_TRANSACTION_QUEUE_KEY =
    'space_transaction_queue';
  private static readonly STAKING_DEDICATED_STAKING_STATS_KEY =
    'staking_dedicated_staking_stats';
  private static readonly STAKING_DEFI_VAULT_STATS_KEY =
    'staking_defi_vault_stats';
  private static readonly STAKING_DEFI_VAULT_STAKES_KEY =
    'staking_defi_vault_stakes';
  private static readonly STAKING_DEFI_MORPHO_EXTRA_REWARDS_KEY =
    'staking_defi_morpho_extra_rewards';
  private static readonly STAKING_DEPLOYMENTS_KEY = 'staking_deployments';
  private static readonly STAKING_REWARDS_FEE_KEY = 'staking_rewards_fee';
  private static readonly STAKING_NETWORK_STATS_KEY = 'staking_network_stats';
  private static readonly STAKING_POOLED_STAKING_STATS_KEY =
    'staking_pooled_staking_stats';
  private static readonly STAKING_STAKES_KEY = 'staking_stakes';
  private static readonly STAKING_TRANSACTION_STATUS_KEY =
    'staking_transaction_status';
  private static readonly SWAPS_FULL_APP_DATA_KEY = 'swaps_full_app_data';
  private static readonly SWAPS_ORDER_KEY = 'swaps_order';
  private static readonly SWAPS_TRANSACTION_ORDERS_KEY =
    'swaps_transaction_orders';
  private static readonly TARGETED_MESSAGING_OUTREACHES =
    'targeted_messaging_outreaches';
  private static readonly TARGETED_MESSAGING_OUTREACH_FILE_PROCESSOR_LOCK =
    'targeted_messaging_outreach_file_processor_lock';
  private static readonly TARGETED_MESSAGING_SUBMISSION_KEY =
    'targeted_messaging_submission';
  private static readonly TARGETED_MESSAGING_TARGETED_SAFE_KEY =
    'targeted_messaging_targeted_safe';
  private static readonly TOKEN_KEY = 'token';
  private static readonly TOKEN_PRICE_KEY = 'token_price';
  private static readonly TOKENS_KEY = 'tokens';
  private static readonly TRANSFER_KEY = 'transfer';
  private static readonly TRANSFERS_KEY = 'transfers';
  private static readonly TRUSTED_FOR_DELEGATE_CALL_CONTRACTS_KEY =
    'trusted_contracts';
  private static readonly UNSUPPORTED_CHAIN_EVENT = 'unsupported_chain_event';
  private static readonly ZERION_BALANCES_KEY = 'zerion_balances';
  private static readonly ZERION_COLLECTIBLES_KEY = 'zerion_collectibles';
  private static readonly ZERION_POSITIONS_KEY = 'zerion_positions';
  private static readonly ZERION_CHAINS_KEY = 'zerion_indexed_chains';
  private static readonly PORTFOLIO_KEY = 'portfolio';
  private static readonly ORM_QUERY_CACHE_KEY = 'orm_query_cache';
  private static readonly NOTIFICATION_SUBSCRIBERS_KEY =
    'notification_subscribers';
  private static readonly TRANSACTIONS_EXPORT_KEY = 'transactions_export';
  private static readonly CONTRACT_ANALYSIS_KEY = 'contract_analysis';
  private static readonly DEADLOCK_ANALYSIS_KEY = 'deadlock_analysis';
  private static readonly RECIPIENT_ANALYSIS_KEY = 'recipient_analysis';
  private static readonly GAS_PRICE_KEY = 'gas_price';
  private static readonly RELAY_FEE_PREVIEW_KEY = 'relay_fee_preview';
  private static readonly GTF_FEE_PREVIEW_KEY = 'gtf_fee_preview';
  private static readonly SAFENET_PAYER_NONCE_KEY = 'safenet_payer_nonce';
  private static readonly SAFENET_CHECKS_KEY = 'safenet_checks';
  private static readonly SPACE_INVITE_EMAILS_KEY = 'space_invite_email_slots';

  static getSafenetPayerNonceCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    const address = args.safeAddress.toLowerCase();
    return `${CacheRouter.SAFENET_PAYER_NONCE_KEY}_${args.chainId}_${address}`;
  }

  static getSafenetChecksRateLimitCacheKey(args: {
    spaceId: number;
    day: string;
  }): string {
    return CacheRouter.getRateLimitCacheKey(
      `${CacheRouter.SAFENET_CHECKS_KEY}_${args.spaceId}_${args.day}`,
    );
  }

  static getSpaceInviteEmailsCacheDir(spaceId: number): CacheDir {
    return new CacheDir(
      CacheRouter.getRateLimitCacheKey(
        `${CacheRouter.SPACE_INVITE_EMAILS_KEY}_${spaceId}`,
      ),
      '',
    );
  }

  static getSpaceInviteeInviteEmailsCacheDir(args: {
    spaceId: number;
    userId: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getRateLimitCacheKey(
        `${CacheRouter.SPACE_INVITE_EMAILS_KEY}_invitee_${args.spaceId}_${args.userId}`,
      ),
      '',
    );
  }

  static getSpaceInviteEmailCooldownCacheDir(args: {
    spaceId: number;
    userId: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getRateLimitCacheKey(
        `${CacheRouter.SPACE_INVITE_EMAILS_KEY}_cooldown_${args.spaceId}_${args.userId}`,
      ),
      '',
    );
  }

  static getAuthNonceCacheKey(nonce: string): string {
    return `${CacheRouter.AUTH_NONCE_KEY}_${nonce}`;
  }

  static getAuthNonceCacheDir(nonce: string): CacheDir {
    return new CacheDir(CacheRouter.getAuthNonceCacheKey(nonce), '');
  }

  static getAuth0ManagementApiTokenCacheDir(): CacheDir {
    return new CacheDir(CacheRouter.AUTH0_MANAGEMENT_API_TOKEN_KEY, '');
  }

  static getBridgeChainsCacheDir(): CacheDir {
    return new CacheDir(CacheRouter.BRIDGE_CHAINS_KEY, '');
  }

  static getBalancesCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_BALANCES_KEY}_${args.safeAddress}`;
  }

  static getBalancesCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    trusted?: boolean;
    excludeSpam?: boolean;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getBalancesCacheKey(args),
      `${args.trusted}_${args.excludeSpam}`,
    );
  }

  static getZerionBalancesCacheKey(args: { safeAddress: Address }): string {
    return `${CacheRouter.ZERION_BALANCES_KEY}_${args.safeAddress}`;
  }

  static getZerionBalancesCacheDir(args: {
    safeAddress: Address;
    fiatCode: string;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getZerionBalancesCacheKey(args),
      args.fiatCode.toUpperCase(),
    );
  }

  static getZerionCollectiblesCacheKey(args: { safeAddress: Address }): string {
    return `${CacheRouter.ZERION_COLLECTIBLES_KEY}_${args.safeAddress}`;
  }

  static getZerionCollectiblesCacheDir(args: {
    safeAddress: Address;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getZerionCollectiblesCacheKey(args),
      `${args.limit}_${args.offset}`,
    );
  }

  static getZerionPositionsCacheKey(args: { safeAddress: Address }): string {
    return `${CacheRouter.ZERION_POSITIONS_KEY}_${args.safeAddress}`;
  }

  static getZerionPositionsCacheDir(args: {
    safeAddress: Address;
    fiatCode: string;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getZerionPositionsCacheKey(args),
      args.fiatCode.toUpperCase(),
    );
  }

  static getRateLimitCacheKey(prefix: string): string {
    return `${prefix}_${CacheRouter.RATE_LIMIT_KEY}`;
  }

  static getSafeCacheDir(args: {
    chainId: string;
    safeAddress: Address;
  }): CacheDir {
    return new CacheDir(CacheRouter.getSafeCacheKey(args), '');
  }

  static getSafeCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_KEY}_${args.safeAddress}`;
  }

  static getIsSafeCacheDir(args: {
    chainId: string;
    safeAddress: Address;
  }): CacheDir {
    return new CacheDir(CacheRouter.getIsSafeCacheKey(args), '');
  }

  static getIsSafeCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_EXISTS_KEY}_${args.safeAddress}`;
  }

  static getBackboneCacheDir(chainId: string): CacheDir {
    return new CacheDir(`${chainId}_${CacheRouter.BACKBONE_KEY}`, '');
  }

  static getSingletonsCacheDir(chainId: string): CacheDir {
    return new CacheDir(`${chainId}_${CacheRouter.SINGLETONS_KEY}`, '');
  }

  /** What the Space's plan grants. Never holds usage. */
  static getSpaceEntitlementsCacheDir(spaceId: number): CacheDir {
    return new CacheDir(`${spaceId}_${CacheRouter.SPACE_ENTITLEMENTS_KEY}`, '');
  }

  static getCollectiblesCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    limit?: number;
    offset?: number;
    trusted?: boolean;
    excludeSpam?: boolean;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getCollectiblesKey(args),
      `${args.limit}_${args.offset}_${args.trusted}_${args.excludeSpam}`,
    );
  }

  static getCollectiblesKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_COLLECTIBLES_KEY}_${args.safeAddress}`;
  }

  static getDelegatesCacheKey(args: {
    chainId: string;
    safeAddress?: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.DELEGATES_KEY}_${args.safeAddress}`;
  }

  static getDelegatesCacheDir(args: {
    chainId: string;
    safeAddress?: Address;
    delegate?: Address;
    delegator?: Address;
    label?: string;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getDelegatesCacheKey(args),
      `${args.delegate}_${args.delegator}_${args.label}_${args.limit}_${args.offset}`,
    );
  }

  static getSafeQueueDelegatesCacheKey(args: {
    chainId: string;
    safeAddress?: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_QUEUE_DELEGATES_KEY}_${args.safeAddress}`;
  }

  static getSafeQueueDelegatesCacheDir(args: {
    chainId: string;
    safeAddress?: Address;
    delegate?: Address;
    delegator?: Address;
    label?: string;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getSafeQueueDelegatesCacheKey(args),
      `${args.delegate}_${args.delegator}_${args.label}_${args.limit}_${args.offset}`,
    );
  }

  static getFirebaseOAuth2TokenCacheDir(): CacheDir {
    return new CacheDir(CacheRouter.FIREBASE_OAUTH2_TOKEN_KEY, '');
  }

  static getTransferCacheDir(args: {
    chainId: string;
    transferId: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.TRANSFER_KEY}_${args.transferId}`,
      '',
    );
  }

  static getTransfersCacheDir(args: {
    chainId: string;
    safeAddress: string;
    onlyErc20?: boolean;
    onlyErc721?: boolean;
    limit?: number;
    offset?: number;
    to?: string;
    from?: string;
    tokenAddress?: string;
    executionDateGte?: string;
    executionDateLte?: string;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getTransfersCacheKey(args),
      `${args.onlyErc20}_${args.onlyErc721}_${args.limit}_${args.offset}_${args.to}_${args.from}_${args.tokenAddress}_${args.executionDateGte}_${args.executionDateLte}`,
    );
  }

  static getTransfersCacheKey(args: {
    chainId: string;
    safeAddress: string;
  }): string {
    return `${args.chainId}_${CacheRouter.TRANSFERS_KEY}_${args.safeAddress}`;
  }

  static getModuleTransactionCacheDir(args: {
    chainId: string;
    moduleTransactionId: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.MODULE_TRANSACTION_KEY}_${args.moduleTransactionId}`,
      '',
    );
  }

  static getModuleTransactionsCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    to?: string;
    txHash?: string;
    module?: string;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getModuleTransactionsCacheKey(args),
      `${args.to}_${args.module}_${args.txHash}_${args.limit}_${args.offset}`,
    );
  }

  static getModuleTransactionsCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.MODULE_TRANSACTIONS_KEY}_${args.safeAddress}`;
  }

  static getIncomingTransfersCacheDir(args: {
    chainId: string;
    safeAddress: string;
    executionDateGte?: string;
    executionDateLte?: string;
    to?: string;
    value?: string;
    tokenAddress?: string;
    txHash?: string;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getIncomingTransfersCacheKey(args),
      `${args.executionDateGte}_${args.executionDateLte}_${args.to}_${args.value}_${args.tokenAddress}_${args.txHash}_${args.limit}_${args.offset}`,
    );
  }

  static getIncomingTransfersCacheKey(args: {
    chainId: string;
    safeAddress: string;
  }): string {
    return `${args.chainId}_${CacheRouter.INCOMING_TRANSFERS_KEY}_${args.safeAddress}`;
  }

  static getIndexingCacheDir(chainId: string): CacheDir {
    return new CacheDir(`${chainId}_${CacheRouter.INDEXING_KEY}`, '');
  }

  static getMultisigTransactionsCacheDir(args: {
    chainId: string;
    safeAddress: string;
    ordering?: string;
    executed?: boolean;
    trusted?: boolean;
    executionDateGte?: string;
    executionDateLte?: string;
    to?: string;
    value?: string;
    nonce?: string;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getMultisigTransactionsCacheKey(args),
      `${args.ordering}_${args.executed}_${args.trusted}_${args.executionDateGte}_${args.executionDateLte}_${args.to}_${args.value}_${args.nonce}_${args.limit}_${args.offset}`,
    );
  }

  static getMultisigTransactionsCacheKey(args: {
    chainId: string;
    safeAddress: string;
  }): string {
    return `${args.chainId}_${CacheRouter.MULTISIG_TRANSACTIONS_KEY}_${args.safeAddress}`;
  }

  static getSafeQueueMultisigTransactionsCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_QUEUE_MULTISIG_TRANSACTIONS_KEY}_${args.safeAddress}`;
  }

  static getSafeQueuedTransactionsCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    nonceOrder?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getSafeQueueMultisigTransactionsCacheKey(args),
      `safe_queue_${args.nonceOrder}_${args.limit}_${args.offset}`,
    );
  }

  static getSpaceTransactionQueueCacheKey(spaceId: number): string {
    return `${spaceId}_${CacheRouter.SPACE_TRANSACTION_QUEUE_KEY}`;
  }

  /**
   * One page of a Space's queue. The field covers the Safes requested, so a
   * page cached for an earlier set of Safes is never served for a later one.
   */
  static getSpaceTransactionQueueCacheDir(args: {
    spaceId: number;
    safes: ReadonlyArray<string>;
    limit: number;
    offset: number;
  }): CacheDir {
    const hash = crypto.createHash('sha256');
    hash.update(
      [args.safes.toSorted().join(','), args.limit, args.offset].join('_'),
    );
    return new CacheDir(
      CacheRouter.getSpaceTransactionQueueCacheKey(args.spaceId),
      hash.digest('hex'),
    );
  }

  static getMultisigTransactionCacheDir(args: {
    chainId: string;
    safeTransactionHash: string;
  }): CacheDir {
    return new CacheDir(CacheRouter.getMultisigTransactionCacheKey(args), '');
  }

  static getMultisigTransactionCacheKey(args: {
    chainId: string;
    safeTransactionHash: string;
  }): string {
    return `${args.chainId}_${CacheRouter.MULTISIG_TRANSACTION_KEY}_${args.safeTransactionHash}`;
  }

  static getSafeQueueMultisigTransactionCacheKey(args: {
    chainId: string;
    safeTransactionHash: string;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_QUEUE_MULTISIG_TRANSACTION_KEY}_${args.safeTransactionHash}`;
  }

  static getSafeQueueMultisigTransactionCacheDir(args: {
    chainId: string;
    safeTransactionHash: string;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getSafeQueueMultisigTransactionCacheKey(args),
      '',
    );
  }

  static getSafeQueueMultisigTransactionsBatchCacheDir(args: {
    chainId: string;
    safeTxHashes: ReadonlyArray<string>;
  }): CacheDir {
    const hash = crypto.createHash('sha256');
    hash.update(args.safeTxHashes.join('_'));
    return new CacheDir(
      `${args.chainId}_${CacheRouter.SAFE_QUEUE_MULTISIG_TRANSACTION_KEY}_batch`,
      hash.digest('hex'),
    );
  }

  static getCreationTransactionCacheDir(args: {
    chainId: string;
    safeAddress: Address;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.CREATION_TRANSACTION_KEY}_${args.safeAddress}`,
      '',
    );
  }

  static getDecodedDataCacheKey(args: {
    chainId: string;
    data: Address;
    to: Address;
  }): string {
    // Calldata is hashed as batched transactions can be tens of KB
    const hash = crypto
      .createHash('sha256')
      .update(args.data.toLowerCase())
      .digest('hex');
    return `${args.chainId}_${CacheRouter.DECODED_DATA_KEY}_${hash}_${args.to}`;
  }

  static getDecodedDataCacheDir(args: {
    chainId: string;
    data: Address;
    to: Address;
  }): CacheDir {
    return new CacheDir(CacheRouter.getDecodedDataCacheKey(args), '');
  }

  static getContractsCacheKey(args: {
    chainId: string;
    address: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.CONTRACTS_KEY}_${args.address}`;
  }

  static getContractsCacheDir(args: {
    chainId: string;
    address: Address;
  }): CacheDir {
    return new CacheDir(CacheRouter.getContractsCacheKey(args), '');
  }

  static getTrustedForDelegateCallContractsCacheKey(chainId: string): string {
    return `${chainId}_${CacheRouter.TRUSTED_FOR_DELEGATE_CALL_CONTRACTS_KEY}`;
  }

  static getTrustedForDelegateCallContractsCacheDir(args: {
    chainId: string;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getTrustedForDelegateCallContractsCacheKey(args.chainId),
      `${args.limit}_${args.offset}`,
    );
  }

  static getAllTransactionsCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    ordering?: string;
    executed?: boolean;
    queued?: boolean;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getAllTransactionsKey(args),
      `${args.ordering}_${args.executed}_${args.queued}_${args.limit}_${args.offset}`,
    );
  }

  static getAllTransactionsKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.ALL_TRANSACTIONS_KEY}_${args.safeAddress}`;
  }

  static getTokenCacheDir(args: {
    chainId: string;
    address: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.TOKEN_KEY}_${args.address}`,
      '',
    );
  }

  static getTokensCacheKey(chainId: string): string {
    return `${chainId}_${CacheRouter.TOKENS_KEY}`;
  }

  static getTokensCacheDir(args: {
    chainId: string;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getTokensCacheKey(args.chainId),
      `${args.limit}_${args.offset}`,
    );
  }

  static getSafesByOwnerV2CacheKey(args: {
    chainId: string;
    ownerAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.OWNERS_SAFE_KEY}_v2_${args.ownerAddress}`;
  }

  static getSafesByOwnerV2CacheDir(args: {
    chainId: string;
    ownerAddress: Address;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getSafesByOwnerV2CacheKey(args),
      `${args.limit}_${args.offset}`,
    );
  }

  static getSafeQueueMessageByHashCacheKey(args: {
    chainId: string;
    messageHash: string;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_QUEUE_MESSAGE_KEY}_${args.messageHash}`;
  }

  static getSafeQueueMessageByHashCacheDir(args: {
    chainId: string;
    messageHash: string;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getSafeQueueMessageByHashCacheKey(args),
      '',
    );
  }

  static getSafeQueueMessagesBySafeCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.SAFE_QUEUE_MESSAGES_KEY}_${args.safeAddress}`;
  }

  static getSafeQueueMessagesBySafeCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getSafeQueueMessagesBySafeCacheKey(args),
      `${args.limit}_${args.offset}`,
    );
  }

  static getChainsCacheKey(): string {
    return CacheRouter.CHAINS_KEY;
  }

  static getChainsCacheDir(args: {
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getChainsCacheKey(),
      `${args.limit}_${args.offset}`,
    );
  }

  static getChainCacheKey(chainId: string): string {
    return `${chainId}_${CacheRouter.CHAIN_KEY}`;
  }

  static getChainCacheDir(chainId: string): CacheDir {
    return new CacheDir(CacheRouter.getChainCacheKey(chainId), '');
  }

  static getGasTokensCacheKey(chainId: string): string {
    return `${chainId}_${CacheRouter.GAS_TOKENS_KEY}`;
  }

  static getGasTokensCacheDir(
    chainId: string,
    args: {
      limit?: number;
      offset?: number;
    },
  ): CacheDir {
    return new CacheDir(
      CacheRouter.getGasTokensCacheKey(chainId),
      `${args.limit}_${args.offset}`,
    );
  }

  static getChainsCacheKeyV2(serviceKey: string): string {
    return `${CacheRouter.CHAINS_KEY}_v2_${serviceKey}`;
  }

  static getChainsCacheDirV2(
    serviceKey: string,
    args: {
      limit?: number;
      offset?: number;
    },
  ): CacheDir {
    return new CacheDir(
      CacheRouter.getChainsCacheKeyV2(serviceKey),
      `${args.limit}_${args.offset}`,
    );
  }

  static getChainCacheKeyV2(serviceKey: string, chainId: string): string {
    return `${chainId}_${CacheRouter.CHAIN_KEY}_v2_${serviceKey}`;
  }

  static getChainCacheDirV2(serviceKey: string, chainId: string): CacheDir {
    return new CacheDir(
      CacheRouter.getChainCacheKeyV2(serviceKey, chainId),
      '',
    );
  }

  static getRelayKey(args: { chainId: string; address: Address }): string {
    return `${args.chainId}_${CacheRouter.RELAY_KEY}_${args.address}`;
  }

  static getRelayCacheDir(args: {
    chainId: string;
    address: Address;
  }): CacheDir {
    return new CacheDir(CacheRouter.getRelayKey(args), '');
  }

  /** Counts the Safe creations and signer deployments relayed for an address. */
  static getRelayCreationCacheDir(args: {
    chainId: string;
    address: Address;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.RELAY_CREATION_KEY}_${args.address}`,
      '',
    );
  }

  static getRelayInProgressCacheDir(args: {
    chainId: string;
    safe: Address;
    /** `null` for a recovery, which does not use the Safe's nonce. */
    nonce: bigint | null;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.RELAY_IN_PROGRESS_KEY}_${args.safe}_${args.nonce ?? 'recovery'}`,
      '',
    );
  }

  static getSponsoredRelaysCacheDir(chainId: string): CacheDir {
    return new CacheDir(`${chainId}_${CacheRouter.SPONSORED_RELAYS_KEY}`, '');
  }

  static getSafeAppsKey(chainId: string): string {
    return `${chainId}_${CacheRouter.SAFE_APPS_KEY}`;
  }

  static getSafeAppsCacheDir(args: {
    chainId?: string;
    clientUrl?: string;
    onlyListed?: boolean;
    url?: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.SAFE_APPS_KEY}`,
      `${args.clientUrl}_${args.onlyListed}_${args.url}`,
    );
  }

  static getNativeCoinPriceCacheDir(args: {
    nativeCoinId: string;
    fiatCode: string;
  }): CacheDir {
    return new CacheDir(
      `${args.nativeCoinId}_${CacheRouter.NATIVE_COIN_PRICE_KEY}_${args.fiatCode.toUpperCase()}`,
      '',
    );
  }

  static getTokenPriceCacheDir(args: {
    chainName: string;
    fiatCode: string;
    tokenAddress: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainName}_${CacheRouter.TOKEN_PRICE_KEY}_${args.tokenAddress}_${args.fiatCode.toUpperCase()}`,
      '',
    );
  }

  static getPriceFiatCodesCacheDir(): CacheDir {
    return new CacheDir(CacheRouter.SAFE_FIAT_CODES_KEY, '');
  }

  static getAccountCacheDir(address: Address): CacheDir {
    return new CacheDir(`${CacheRouter.ACCOUNT_KEY}_${address}`, '');
  }

  static getAccountDataTypesCacheDir(): CacheDir {
    return new CacheDir(CacheRouter.ACCOUNT_DATA_TYPES_KEY, '');
  }

  static getAccountDataSettingsCacheDir(address: Address): CacheDir {
    return new CacheDir(
      `${CacheRouter.ACCOUNT_DATA_SETTINGS_KEY}_${address}`,
      '',
    );
  }

  static getCounterfactualSafeCacheDir(
    chainId: string,
    predictedAddress: Address,
  ): CacheDir {
    return new CacheDir(
      `${chainId}_${CacheRouter.COUNTERFACTUAL_SAFE_KEY}_${predictedAddress}`,
      '',
    );
  }

  static getCounterfactualSafesCacheDir(address: Address): CacheDir {
    return new CacheDir(
      `${CacheRouter.COUNTERFACTUAL_SAFES_KEY}_${address}`,
      '',
    );
  }

  static getRpcRequestsKey(chainId: string): string {
    return `${chainId}_${CacheRouter.RPC_REQUESTS_KEY}`;
  }

  static getRpcRequestsCacheDir(args: {
    chainId: string;
    method: string;
    params: string;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getRpcRequestsKey(args.chainId),
      `${args.method}_${args.params}`,
    );
  }

  // Keyed by chain: testnet chains are served by a different Kiln environment
  static getStakingDeploymentsCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_DEPLOYMENTS_KEY}`,
      args.cacheType,
    );
  }

  static getStakingRewardsFeeCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
    contract: Address;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_REWARDS_FEE_KEY}_${args.contract}`,
      args.cacheType,
    );
  }

  static getStakingNetworkStatsCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_NETWORK_STATS_KEY}`,
      args.cacheType,
    );
  }

  static getStakingDedicatedStakingStatsCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_DEDICATED_STAKING_STATS_KEY}`,
      args.cacheType,
    );
  }

  static getStakingPooledStakingStatsCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
    pool: Address;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_POOLED_STAKING_STATS_KEY}_${args.pool}`,
      args.cacheType,
    );
  }

  static getStakingDefiVaultStatsCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
    vault: Address;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_DEFI_VAULT_STATS_KEY}_${args.vault}`,
      args.cacheType,
    );
  }

  static getStakingDefiVaultStakesCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
    safeAddress: Address;
    vault: Address;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_DEFI_VAULT_STAKES_KEY}_${args.safeAddress}_${args.vault}`,
      args.cacheType,
    );
  }

  static getStakingDefiMorphoExtraRewardsCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
    safeAddress: Address;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_DEFI_MORPHO_EXTRA_REWARDS_KEY}_${args.safeAddress}`,
      args.cacheType,
    );
  }

  /**
   * Calculated the chain/Safe-specific cache key of {@link Stake}.
   *
   * @param {string} args.chainId - Chain ID
   * @param {string} args.safeAddress - Safe address
   * @returns {string} - Cache key
   */
  static getStakingStakesCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.STAKING_STAKES_KEY}_${args.safeAddress}`;
  }

  /**
   * Calculate cache directory for staking stakes.
   *
   * Note: This function hashes the validators' public keys to keep the
   * cache field short and deterministic. Redis and other cache systems
   * may experience performance degradation with long fields.
   *
   * @param {string} args.cacheType - Cache type (earn or staking)
   * @param {string} args.chainId - Chain ID
   * @param {string} args.safeAddress - Safe address
   * @param {string} args.validatorsPublicKeys - Array of validators public keys
   * @returns {@link CacheDir} - Cache directory
   */
  static getStakingStakesCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
    safeAddress: Address;
    validatorsPublicKeys: Array<Address>;
  }): CacheDir {
    const hash = crypto.createHash('sha256');
    hash.update(args.validatorsPublicKeys.join('_'));
    return new CacheDir(
      CacheRouter.getStakingStakesCacheKey(args),
      `${args.cacheType}_${hash.digest('hex')}`,
    );
  }

  static getUnsupportedChainEventCacheKey(chainId: string): string {
    return `${chainId}_${CacheRouter.UNSUPPORTED_CHAIN_EVENT}`;
  }

  static getStakingTransactionStatusCacheDir(args: {
    cacheType: 'earn' | 'staking';
    chainId: string;
    txHash: Hash;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.STAKING_TRANSACTION_STATUS_KEY}_${args.txHash}`,
      args.cacheType,
    );
  }

  static getSwapsFullAppDataCacheKey(args: {
    chainId: string;
    appDataHash: string;
  }): string {
    return `${args.chainId}_${CacheRouter.SWAPS_FULL_APP_DATA_KEY}_${args.appDataHash.toLowerCase()}`;
  }

  static getSwapsFullAppDataCacheDir(args: {
    chainId: string;
    appDataHash: string;
  }): CacheDir {
    return new CacheDir(CacheRouter.getSwapsFullAppDataCacheKey(args), '');
  }

  static getSwapsOrderCacheKey(args: {
    chainId: string;
    orderUid: string;
  }): string {
    return `${args.chainId}_${CacheRouter.SWAPS_ORDER_KEY}_${args.orderUid.toLowerCase()}`;
  }

  static getSwapsOrderCacheDir(args: {
    chainId: string;
    orderUid: string;
  }): CacheDir {
    return new CacheDir(CacheRouter.getSwapsOrderCacheKey(args), '');
  }

  static getSwapsTransactionOrdersCacheKey(args: {
    chainId: string;
    txHash: string;
  }): string {
    return `${args.chainId}_${CacheRouter.SWAPS_TRANSACTION_ORDERS_KEY}_${args.txHash.toLowerCase()}`;
  }

  static getSwapsTransactionOrdersCacheDir(args: {
    chainId: string;
    txHash: string;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getSwapsTransactionOrdersCacheKey(args),
      '',
    );
  }

  static getTargetedSafeCacheKey(outreachId: number): string {
    return `${CacheRouter.TARGETED_MESSAGING_TARGETED_SAFE_KEY}_${outreachId}`;
  }

  static getTargetedSafeCacheDir(args: {
    outreachId: number;
    safeAddress: Address;
    chainId?: string;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getTargetedSafeCacheKey(args.outreachId),
      `${args.safeAddress}_${args.chainId ?? 'null'}`,
    );
  }

  static getSubmissionCacheKey(outreachId: number): string {
    return `${CacheRouter.TARGETED_MESSAGING_SUBMISSION_KEY}_${outreachId}`;
  }

  static getSubmissionCacheDir(args: {
    outreachId: number;
    safeAddress: Address;
    signerAddress: Address;
    chainId: string | null;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getSubmissionCacheKey(args.outreachId),
      `${args.safeAddress}_${args.signerAddress}_${args.chainId ?? 'null'}`,
    );
  }

  static getOutreachesCacheDir(): CacheDir {
    return new CacheDir(CacheRouter.TARGETED_MESSAGING_OUTREACHES, '');
  }

  static getOutreachFileProcessorCacheKey(): string {
    return CacheRouter.TARGETED_MESSAGING_OUTREACH_FILE_PROCESSOR_LOCK;
  }

  static getOutreachFileProcessorCacheDir(): CacheDir {
    return new CacheDir(CacheRouter.getOutreachFileProcessorCacheKey(), '');
  }

  static getTransactionsExportCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.TRANSACTIONS_EXPORT_KEY}_${args.safeAddress}`;
  }

  static getTransactionsExportCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    executionDateGte?: string;
    executionDateLte?: string;
    limit?: number;
    offset?: number;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getTransactionsExportCacheKey(args),
      `${args.executionDateGte}_${args.executionDateLte}_${args.limit}_${args.offset}`,
    );
  }

  /**
   * Gets the in-memory cache key for the given cacheDir.
   */
  static getMemoryKey(cacheDir: CacheDir): string {
    return `${cacheDir.key}:${cacheDir.field}`;
  }

  /**
   * Gets Redis cache key for the ORM query cache.
   *
   * @param {string} prefix - Prefix for the cache key
   * @param {string} chainId - Chain ID
   * @param {string} safeAddress - Safe address
   *
   * @returns {string} - Cache key
   */
  static getOrnCacheKey(
    prefix: string,
    chainId: string,
    safeAddress: Address,
  ): string {
    return `${CacheRouter.ORM_QUERY_CACHE_KEY}:${prefix}:${chainId}:${safeAddress}`;
  }

  static getNotificationSubscribersCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.NOTIFICATION_SUBSCRIBERS_KEY}_${args.safeAddress}`;
  }

  static getNotificationSubscribersCacheDir(args: {
    chainId: string;
    safeAddress: Address;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getNotificationSubscribersCacheKey(args),
      '',
    );
  }

  /**
   * Gets cache directory for contract analysis results.
   *
   * @param {string} args.chainId - Chain ID
   * @param {Address} args.safeAddress - Safe address
   * @param {ExtractedContract[]} args.contracts - Array of contract addresses and interaction metadata
   * @returns {CacheDir} - Cache directory
   */
  static getContractAnalysisCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    contracts: Array<ExtractedContract>;
  }): CacheDir {
    const contractsHash = crypto.createHash('sha256');
    const contractsString = args.contracts
      .sort((a, b) => a.address.localeCompare(b.address))
      .map(
        ({ address, isDelegateCall, fallbackHandler }) =>
          `${address}:${isDelegateCall}:${fallbackHandler ?? 'none'}`,
      )
      .join(',');
    contractsHash.update(contractsString);
    return new CacheDir(
      `${args.chainId}_${CacheRouter.CONTRACT_ANALYSIS_KEY}_${args.safeAddress}`,
      contractsHash.digest('hex'),
    );
  }

  /**
   * Gets cache directory for deadlock analysis results.
   *
   * @param {string} args.chainId - Chain ID
   * @param {Address} args.safeAddress - Safe address
   * @param {Array<BaseDataDecoded>} args.dataDecoded - The decoded owner change function data
   * @returns {CacheDir} - Cache directory
   */
  static getDeadlockAnalysisCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    dataDecoded: Array<BaseDataDecoded>;
  }): CacheDir {
    const hash = crypto.createHash('sha256');
    for (const dd of args.dataDecoded) {
      const params =
        dd.parameters
          ?.map((p) => `${p.name}=${JSON.stringify(p.value)}`)
          .join('|') ?? 'none';
      hash.update(`${dd.method}:${params};`);
    }
    return new CacheDir(
      `${args.chainId}_${CacheRouter.DEADLOCK_ANALYSIS_KEY}_${args.safeAddress}`,
      hash.digest('hex'),
    );
  }

  /**
   * Gets cache directory for recipient analysis results.
   *
   * @param {string} args.chainId - Chain ID
   * @param {string} args.safeAddress - Safe address
   * @param {Address[]} args.recipients - Array of recipient addresses
   * @param {TransactionInfo} args.txInfo - The transaction info
   * @returns {CacheDir} - Cache directory
   */
  static getRecipientAnalysisCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    recipients: Array<Address>;
    txInfo?: TransactionInfo;
  }): CacheDir {
    const hash = crypto.createHash('sha256');
    hash.update(args.recipients.sort().join(','));
    if (args.txInfo) {
      try {
        hash.update(JSON.stringify(args.txInfo));
      } catch {
        // fallback: do not update hash if serialization fails
      }
    }
    return new CacheDir(
      `${args.chainId}_${CacheRouter.RECIPIENT_ANALYSIS_KEY}_${args.safeAddress}`,
      hash.digest('hex'),
    );
  }

  /**
   * Per-address Blockaid verdict cache.
   * @param {string} args.chainId - The chain ID.
   * @param {string} args.address - The lowercased address.
   * @returns {CacheDir} - Cache directory.
   */
  static getMaliciousAddressScanCacheDir(args: {
    chainId: string;
    address: string;
  }): CacheDir {
    return new CacheDir(
      `${args.chainId}_${CacheRouter.MALICIOUS_ADDRESS_SCAN_KEY}_${args.address}`,
      '',
    );
  }

  static getPortfolioCacheKey(args: { address: Address }): string {
    return `${CacheRouter.PORTFOLIO_KEY}_${args.address}_zerion`;
  }

  /**
   * When the Zerion caches of an address were last cleared, in epoch ms. Kept
   * for the settle window only, so a refetch right after a transaction is not
   * cached for the full TTL.
   */
  static getPortfolioClearedAtCacheKey(args: { address: Address }): string {
    return `${CacheRouter.PORTFOLIO_KEY}_${args.address}_cleared_at`;
  }

  /**
   * Cooldown counter that skips repeat portfolio cache clears for the same address.
   */
  static getPortfolioClearCooldownCacheKey(args: { address: Address }): string {
    return CacheRouter.getRateLimitCacheKey(
      `${CacheRouter.PORTFOLIO_KEY}_clear_${args.address}`,
    );
  }

  /**
   * Cache for full portfolio (positions endpoint). Zerion /v1/wallets/{address}/positions.
   * Not keyed by `trusted`: the Zerion call is the same for both values.
   */
  static getPortfolioCacheDir(args: {
    address: Address;
    fiatCode: string;
    isTestnet?: boolean;
  }): CacheDir {
    const testnetSuffix = args.isTestnet ? '_testnet' : '';
    return new CacheDir(
      CacheRouter.getPortfolioCacheKey(args),
      `${args.fiatCode.toLowerCase()}${testnetSuffix}`,
    );
  }

  static getZerionChainsCacheDir(
    isTestnet: boolean,
    direction?: 'networkToChainId' | 'chainIdToNetwork',
  ): CacheDir {
    let field: string;
    if (direction === 'chainIdToNetwork') {
      field = isTestnet ? 'mapping_reverse_testnet' : 'mapping_reverse';
    } else {
      // Default to 'networkToChainId' for backward compatibility
      field = isTestnet ? 'mapping_testnet' : 'mapping';
    }
    return new CacheDir(CacheRouter.ZERION_CHAINS_KEY, field);
  }

  static getGasPriceCacheDir(chainId: string): CacheDir {
    return new CacheDir(`${chainId}_${CacheRouter.GAS_PRICE_KEY}`, '');
  }

  /**
   * Gets the cache key for relay-fee preview.
   */
  static getRelayFeePreviewCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.RELAY_FEE_PREVIEW_KEY}_${args.safeAddress}`;
  }

  /**
   * Gets cache directory for relay-fee preview.
   * The field is a hash of request parameters to ensure uniqueness.
   *
   * @param args.chainId - Chain ID
   * @param args.safeAddress - Safe address
   * @param args.to - Transaction recipient
   * @param args.value - Transaction value
   * @param args.data - Transaction data
   * @param args.operation - Operation type (0=Call, 1=DelegateCall)
   * @param args.gasToken - Gas token address
   * @param args.threshold - Safe threshold (number of signatures)
   * @returns CacheDir - Cache directory
   */
  static getRelayFeePreviewCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    to: Address;
    value: string;
    data: string;
    operation: number;
    gasToken: Address;
    threshold: number;
    nonce: string;
    origin?: string;
    fiatCode?: string;
  }): CacheDir {
    const hash = crypto.createHash('sha256');
    hash.update(
      `${args.to}_${args.value}_${args.data}_${args.operation}_${args.gasToken}_${args.threshold}_${args.nonce}_${args.origin ?? Origin.NATIVE}_${args.fiatCode ?? 'USD'}`,
    );
    return new CacheDir(
      CacheRouter.getRelayFeePreviewCacheKey(args),
      hash.digest('hex'),
    );
  }

  static getGtfFeePreviewCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.GTF_FEE_PREVIEW_KEY}_${args.safeAddress}`;
  }

  /**
   * Gets cache directory for GTF fee preview.
   * The field is a hash of request parameters to ensure uniqueness.
   * Nonce is included because it determines the safeTxHash.
   *
   * @param args.chainId - Chain ID
   * @param args.safeAddress - Safe address
   * @param args.to - Transaction recipient
   * @param args.value - Transaction value
   * @param args.data - Transaction data
   * @param args.operation - Operation type (0=Call, 1=DelegateCall)
   * @param args.nonce - Safe transaction nonce
   * @param args.gasToken - Gas token address
   * @param args.threshold - Safe threshold (number of signatures)
   * @param args.origin - Transaction origin
   * @returns CacheDir - Cache directory
   */
  static getGtfFeePreviewCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    to: Address;
    value: string;
    data: string;
    operation: number;
    nonce: string;
    gasToken: Address;
    threshold: number;
    origin?: string;
  }): CacheDir {
    const hash = crypto.createHash('sha256');
    hash.update(
      `${args.to}_${args.value}_${args.data}_${args.operation}_${args.nonce}_${args.gasToken}_${args.threshold}_${args.origin ?? Origin.NATIVE}`,
    );
    return new CacheDir(
      CacheRouter.getGtfFeePreviewCacheKey(args),
      hash.digest('hex'),
    );
  }

  static getBillingPlanCacheDir(planId: string): CacheDir {
    return new CacheDir(`${planId}_${CacheRouter.BILLING_PLAN_KEY}`, '');
  }

  /**
   * The key, not a dir: the status filter is the hash *field*, so deleting this
   * key drops every filter cached for the customer at once. A caller that needs
   * one filter gone on its own cannot use this.
   */
  static getBillingSubscriptionsCacheKey(upstreamCustomerId: string): string {
    return `${upstreamCustomerId}_${CacheRouter.BILLING_SUBSCRIPTIONS_KEY}`;
  }

  static getBillingSubscriptionsCacheDir(args: {
    upstreamCustomerId: string;
    status: SubscriptionStatusFilter;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getBillingSubscriptionsCacheKey(args.upstreamCustomerId),
      args.status,
    );
  }

  static getBillingPaymentLinksCacheDir(upstreamCustomerId?: string): CacheDir {
    return new CacheDir(
      CacheRouter.BILLING_PAYMENT_LINKS_KEY,
      upstreamCustomerId ?? '',
    );
  }

  /**
   * The policy state of one Safe, as read from the Policy Indexer.
   *
   * Keyed per Safe even though the indexer is queried for many at once: a set-
   * keyed entry could not be invalidated when one Safe's policies change, and a
   * Safe's own key is what `clearPolicyIndexerState` deletes.
   */
  static getPolicyIndexerStateCacheDir(args: {
    chainId: string;
    safeAddress: Address;
    guardPolicyKinds: ReadonlyArray<string>;
  }): CacheDir {
    return new CacheDir(
      CacheRouter.getPolicyIndexerStateCacheKey(args),
      [...args.guardPolicyKinds].sort().join(','),
    );
  }

  static getPolicyIndexerStateCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return `${args.chainId}_${CacheRouter.POLICY_INDEXER_STATE_KEY}_${args.safeAddress}`;
  }
}
