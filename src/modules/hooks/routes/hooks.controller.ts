// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import type { Event } from '#/modules/hooks/routes/entities/event.entity';
import { EventSchema } from '#/modules/hooks/routes/entities/schemas/event.schema';
import { HooksService } from '#/modules/hooks/routes/hooks.service';
import { BasicAuthGuard } from '#/routes/common/auth/basic-auth.guard';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@Controller({
  path: '',
  version: '1',
})
@ApiExcludeController()
export class HooksController {
  constructor(
    private readonly hooksService: HooksService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {}

  @UseGuards(BasicAuthGuard)
  @Post('/hooks/events')
  @HttpCode(202)
  postEvent(@Body(new ValidationPipe(EventSchema)) event: Event): void {
    this.hooksService.onEvent(event).catch((error) => {
      this.loggingService.error(error);
    });
  }
}
