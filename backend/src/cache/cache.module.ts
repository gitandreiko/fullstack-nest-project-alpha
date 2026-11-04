import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { createCacheConfig } from './cache.config';
import { CacheService } from './cache.service';
import { CACHE_CONFIG, CacheConfig, REDIS_CLIENT } from './cache.tokens';

@Module({
	imports: [ConfigModule],
	providers: [
		{
			provide: CACHE_CONFIG,
			inject: [ConfigService],
			useFactory: createCacheConfig,
		},
		{
			provide: REDIS_CLIENT,
			inject: [CACHE_CONFIG],
			useFactory: (config: CacheConfig): Redis | null => {
				if (!config.enabled) return null;
				if (!config.redisUrl) throw new Error('REDIS_URL is required when cache is enabled');

				return new Redis(config.redisUrl, {
					lazyConnect: true,
					enableOfflineQueue: false,
					enableReadyCheck: true,
					maxRetriesPerRequest: 1,
					connectTimeout: 500,
					retryStrategy: () => null,
				});
			},
		},
		CacheService,
	],
	exports: [CacheService],
})
export class CacheModule {}
