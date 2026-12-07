import { S3Client } from '@aws-sdk/client-s3';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { S3ObjectStorageService } from './s3-object-storage.service';
import { OBJECT_STORAGE, S3_CLIENT, STORAGE_CONFIG, StorageConfig } from './storage.tokens';

function required(config: ConfigService, name: string): string {
	const value = config.get<string>(name);
	if (!value?.trim()) throw new Error(`${name} is required`);
	return value;
}

function readTtl(config: ConfigService, name: string, fallback: number): number {
	const value = Number(config.get<string>(name) ?? fallback);
	if (!Number.isInteger(value) || value < 1 || value > 604800) {
		throw new Error(`${name} must be an integer between 1 and 604800 seconds`);
	}
	return value;
}

function readPathStyle(config: ConfigService): boolean {
	const value = config.get<string>('S3_FORCE_PATH_STYLE') ?? 'false';
	if (value === 'true') return true;
	if (value === 'false') return false;
	throw new Error('S3_FORCE_PATH_STYLE must be true or false');
}

@Module({
	imports: [ConfigModule],
	providers: [
		{
			provide: STORAGE_CONFIG,
			inject: [ConfigService],
			useFactory: (config: ConfigService): StorageConfig => ({
				bucket: required(config, 'S3_BUCKET'),
				uploadTtlSeconds: readTtl(config, 'S3_UPLOAD_TTL_SECONDS', 600),
				downloadTtlSeconds: readTtl(config, 'S3_DOWNLOAD_TTL_SECONDS', 300),
			}),
		},
		{
			provide: S3_CLIENT,
			inject: [ConfigService],
			useFactory: (config: ConfigService) =>
				new S3Client({
					endpoint: required(config, 'S3_ENDPOINT'),
					region: config.get<string>('S3_REGION') ?? 'ru-central1',
					forcePathStyle: readPathStyle(config),
					credentials: {
						accessKeyId: required(config, 'S3_ACCESS_KEY_ID'),
						secretAccessKey: required(config, 'S3_SECRET_ACCESS_KEY'),
					},
					// The browser supplies the upload body after the URL is signed.
					requestChecksumCalculation: 'WHEN_REQUIRED',
				}),
		},
		S3ObjectStorageService,
		{ provide: OBJECT_STORAGE, useExisting: S3ObjectStorageService },
	],
	exports: [OBJECT_STORAGE, STORAGE_CONFIG],
})
export class StorageModule {}
