import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Kysely } from 'kysely';
import { RateProvider } from './application/ports';
import { AppModule } from './app.module';
import { AppConfig } from './config';
import { Database } from './infrastructure/db/schema';
import { AllExceptionsFilter } from './interface/http/exception.filter';

export async function createApp(options: {
  config: AppConfig;
  db: Kysely<Database>;
  rateProvider?: RateProvider;
  logger?: false;
}): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.register(options), {
    logger: options.logger ?? ['log', 'warn', 'error'],
  });
  app.useGlobalFilters(new AllExceptionsFilter());
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('ledger-core')
      .setDescription(
        'Double-entry accounting ledger. Debits = credits is enforced by a deferred constraint trigger in PostgreSQL; ' +
          'posted records are immutable; corrections are reversing entries.',
      )
      .setVersion('1.0.0')
      .build(),
  );
  SwaggerModule.setup('docs', app, document);
  return app;
}
