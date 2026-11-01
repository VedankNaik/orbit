import { Controller, Get } from '@nestjs/common';
import { BriefingService } from './briefing.service.js';

@Controller('briefing')
export class BriefingController {
  constructor(private readonly briefing: BriefingService) {}

  /** n8n's daily Trigger calls this to deliver the Briefing. */
  @Get('run')
  async run(): Promise<{ message: string }> {
    return { message: await this.briefing.run() };
  }
}
