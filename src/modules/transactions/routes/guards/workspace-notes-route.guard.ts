// SPDX-License-Identifier: FSL-1.1-MIT
import { type CanActivate, Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';

/** Serves the Workspace notes routes only with `features.workspaceNotes` on. */
@Injectable()
export class WorkspaceNotesRouteGuard implements CanActivate {
  private readonly isEnabled: boolean;

  constructor(
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
  ) {
    this.isEnabled = configurationService.getOrThrow<boolean>(
      'features.workspaceNotes',
    );
  }

  canActivate(): boolean {
    return this.isEnabled;
  }
}
