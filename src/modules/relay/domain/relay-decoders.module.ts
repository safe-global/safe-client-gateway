// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { DelayModifierDecoder } from '#/modules/alerts/domain/contracts/decoders/delay-modifier-decoder.helper';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import { SafeDecoder } from '#/modules/contracts/domain/decoders/safe-decoder.helper';
import { SafeGuardManagerDecoder } from '#/modules/policies/domain/contracts/decoders/safe-guard-manager-decoder.helper';
import { Erc20Decoder } from '#/modules/relay/domain/contracts/decoders/erc-20-decoder.helper';
import { ProxyFactoryDecoder } from '#/modules/relay/domain/contracts/decoders/proxy-factory-decoder.helper';
import { SignerFactoryDecoder } from '#/modules/relay/domain/contracts/decoders/signer-factory-decoder.helper';

@Module({
  providers: [
    SafeDecoder,
    Erc20Decoder,
    MultiSendDecoder,
    ProxyFactoryDecoder,
    DelayModifierDecoder,
    SignerFactoryDecoder,
    SafeGuardManagerDecoder,
  ],
  exports: [
    SafeDecoder,
    Erc20Decoder,
    MultiSendDecoder,
    ProxyFactoryDecoder,
    DelayModifierDecoder,
    SignerFactoryDecoder,
    SafeGuardManagerDecoder,
  ],
})
export class RelayDecodersModule {}
