// SPDX-License-Identifier: FSL-1.1-MIT

export interface KmsSignerConfig {
  keyId: string;
  webIdentityTokenFile?: string;
  timeouts?: { connectionMs: number; requestMs: number };
}
