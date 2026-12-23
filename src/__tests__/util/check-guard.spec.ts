// SPDX-License-Identifier: FSL-1.1-MIT
import 'reflect-metadata';
import { Controller, Get, UseGuards } from '@nestjs/common';
import { checkGuardIsApplied } from './check-guard';

class TestGuard {}
class AnotherGuard {}

@Controller('test')
export class TestController {
  @Get('guarded')
  @UseGuards(TestGuard)
  getWithGuard(): string {
    return 'test';
  }
  @Get('multi-guarded')
  @UseGuards(AnotherGuard, TestGuard)
  getWithGuards(): string {
    return 'test';
  }
  @Get('unguarded')
  getWithoutGuard(): string {
    return 'test';
  }
}

describe('checkGuardIsApplied', () => {
  it('should verify that the specified guard is applied to the controller function', () => {
    checkGuardIsApplied(TestGuard, TestController.prototype.getWithGuard);
  });

  it('should find a guard that is not the first one applied', () => {
    checkGuardIsApplied(TestGuard, TestController.prototype.getWithGuards);
  });

  it('should throw an error if the guard is not applied to the controller function', () => {
    expect(() =>
      checkGuardIsApplied(TestGuard, TestController.prototype.getWithoutGuard),
    ).toThrow();
  });

  it('should throw an error if the guard name does not match', () => {
    expect(() =>
      checkGuardIsApplied(AnotherGuard, TestController.prototype.getWithGuard),
    ).toThrow();
  });
});
