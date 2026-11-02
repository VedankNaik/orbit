import { Module, OnModuleInit } from '@nestjs/common';
import { GoogleAccessError } from '../google/google-api.js';
import { TelegramModule } from '../telegram/telegram.module.js';
import { TelegramService } from '../telegram/telegram.service.js';
import { GoogleTasksService } from './google-tasks.service.js';
import { TasksService } from './tasks.service.js';

@Module({
  imports: [TelegramModule],
  providers: [GoogleTasksService, TasksService],
  exports: [GoogleTasksService],
})
export class TasksModule implements OnModuleInit {
  constructor(
    private readonly telegram: TelegramService,
    private readonly tasks: TasksService,
  ) {}

  onModuleInit(): void {
    this.telegram.command('task', async (args) => {
      let reply: string;
      try {
        reply = await this.tasks.run(args);
      } catch (err) {
        // Reply so the user isn't left waiting; rethrown to be logged.
        await this.telegram.send(
          err instanceof GoogleAccessError
            ? 'Google Tasks refused my access. Check that GOOGLE_REFRESH_TOKEN is valid and has the tasks scope.'
            : "Sorry, I couldn't reach Google Tasks. Try again later.",
        );
        throw err;
      }
      await this.telegram.send(reply);
    });
  }
}
