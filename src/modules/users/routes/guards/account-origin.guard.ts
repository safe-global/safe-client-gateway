// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';

@Injectable()
export class AccountOriginGuard implements CanActivate {
  private readonly allowedOrigins: ReadonlySet<string>;

  constructor(
    @Inject(IConfigurationService) configuration: IConfigurationService,
  ) {
    const configured = configuration.get<Array<string>>(
      'auth.accountMutationOrigins',
    );
    const url = URL.parse(
      configuration.getOrThrow<string>('auth.postLoginRedirectUri'),
    );
    const fallback =
      url?.protocol === 'https:' || url?.protocol === 'http:'
        ? [url.origin]
        : [];
    this.allowedOrigins = new Set(configured ?? fallback);
  }

  canActivate(context: ExecutionContext): boolean {
    const { origin } = context.switchToHttp().getRequest<HttpRequest>().headers;
    if (typeof origin !== 'string' || !this.allowedOrigins.has(origin)) {
      throw new HttpExceptionNoLog('untrusted_origin', HttpStatus.FORBIDDEN);
    }
    return true;
  }
}
