export const CACHE_CONFIG = Symbol('CACHE_CONFIG');
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

export interface CacheConfig {
	readonly enabled: boolean;
	readonly redisUrl?: string;
	readonly projectsTtlSeconds: number;
	readonly searchTtlSeconds: number;
	readonly lockTtlMs: number;
}
