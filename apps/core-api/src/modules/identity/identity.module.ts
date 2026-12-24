import { Module } from '@nestjs/common';
import { SessionAuthGuard } from './session-auth.guard';
import { DatabaseModule } from '../../database/database.module';
import { IdentityController } from './identity.controller';
import { IdentityService } from './identity.service';

@Module({
  imports: [DatabaseModule],
  controllers: [IdentityController],
  providers: [IdentityService, SessionAuthGuard],
  // 导出给后续业务模块使用，@UseGuard(SessionAuthGuard)
  exports: [IdentityService, SessionAuthGuard],
})
export class IdentityModule {}
