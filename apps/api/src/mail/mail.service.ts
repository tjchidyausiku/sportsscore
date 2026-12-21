import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { CONFIG, type AppConfig } from '../config';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Thin SMTP sender (Mailpit locally). Throws if the message cannot be handed off. */
@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly transport: Transporter;
  private readonly from: string;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.from = config.MAIL_FROM;
    this.transport = createTransport(config.SMTP_URL, {
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  async send(msg: MailMessage): Promise<void> {
    await this.transport.sendMail({ ...msg, from: this.from });
  }

  onModuleDestroy(): void {
    this.transport.close();
  }
}
