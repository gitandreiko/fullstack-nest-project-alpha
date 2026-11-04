import { ConfigService } from '@nestjs/config';
import { CacheConfig } from './cache.tokens';

function enabledValue(value: string | undefined): boolean {
	if (value === undefined || value === 'false') return false;
	if (value === 'true') return true;
	throw new Error('CACHE_ENABLED must be true or false');
}

function positiveInteger(value: string | undefined, fallback: number, name: string): number {
	const parsed = Number(value ?? fallback);
	if (!Number.isSafeInteger(parsed) || parsed < 1) {
		throw new Error(`${name} must be a positive integer`);
	}
	return parsed;
}

function redisUrl(value: string | undefined, enabled: boolean): string | undefined {
	if (!enabled) return undefined;
	if (!value?.trim()) throw new Error('REDIS_URL is required when cache is enabled');
	try {
		const url = new URL(value);
		if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname) {
			throw new Error();
		}
	} catch {
		throw new Error('REDIS_URL must be a valid redis:// or rediss:// URL');
	}
	return value;
}

export function createCacheConfig(config: ConfigService): CacheConfig {
	const enabled = enabledValue(config.get<string>('CACHE_ENABLED'));
	return {
		enabled,
		redisUrl: redisUrl(config.get<string>('REDIS_URL'), enabled),
		projectsTtlSeconds: positiveInteger(
			config.get<string>('CACHE_PROJECTS_TTL_SECONDS'),
			60,
			'CACHE_PROJECTS_TTL_SECONDS',
		),
		searchTtlSeconds: positiveInteger(
			config.get<string>('CACHE_SEARCH_TTL_SECONDS'),
			30,
			'CACHE_SEARCH_TTL_SECONDS',
		),
		lockTtlMs: positiveInteger(config.get<string>('CACHE_LOCK_TTL_MS'), 5000, 'CACHE_LOCK_TTL_MS'),
	};
}
