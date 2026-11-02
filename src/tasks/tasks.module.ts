import { Module, OnModuleInit } from '@nestjs/common';
import { TelegramModule } from '../telegram/telegram.module.js';
import { TelegramService } from '../telegram/telegram.service.js';
import { GoogleTasksService } from './google-tasks.service.js';
import { TasksService } from './tasks.service.js';

@Module({
  imports: [TelegramModule],
  providers: [GoogleTasksService, TasksService],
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
          "Sorry, I couldn't reach Google Tasks. Try again later.",
        );
        throw err;
      }
      await this.telegram.send(reply);
    });
  }
}
