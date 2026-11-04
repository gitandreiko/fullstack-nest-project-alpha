import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { CACHE_CONFIG, CacheConfig, REDIS_CLIENT } from './cache.tokens';

interface SearchParams {
	q: string;
	limit: number;
	offset: number;
}

interface CacheRead<T> {
	available: boolean;
	hit: boolean;
	value?: T;
}

const releaseLockScript = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

export function ttlWithJitter(ttlSeconds: number, random: () => number = Math.random): number {
	const min = Math.max(1, Math.ceil(ttlSeconds * 0.9));
	const max = Math.max(min, Math.floor(ttlSeconds * 1.1));
	return min + Math.floor(random() * (max - min + 1));
}

@Injectable()
export class CacheService implements OnModuleDestroy {
	private readonly logger = new Logger(CacheService.name);
	private readonly lastWarningAt = new Map<string, number>();
	private connectionPromise: Promise<boolean> | null = null;
	private nextConnectAt = 0;
	private closing = false;

	constructor(
		@Inject(CACHE_CONFIG) private readonly config: CacheConfig,
		@Inject(REDIS_CLIENT) private readonly client: Redis | null,
	) {
		this.client?.on('error', (error: Error) => this.warnRedis('client', error));
	}

	get projectsTtlSeconds(): number {
		return this.config.projectsTtlSeconds;
	}

	get searchTtlSeconds(): number {
		return this.config.searchTtlSeconds;
	}

	workspaceVersionKey(workspaceId: string): string {
		return `wsdocs:v1:workspace:${workspaceId}:version`;
	}

	async getWorkspaceVersion(workspaceId: string): Promise<string | null> {
		const client = this.client;
		if (!client || !(await this.ensureConnected())) return null;
		try {
			return (await client.get(this.workspaceVersionKey(workspaceId))) ?? '0';
		} catch (error) {
			this.warnRedis('version', error);
			return null;
		}
	}

	projectsKey(workspaceId: string, version: string): string {
		return `wsdocs:v1:workspace:${workspaceId}:v${version}:projects`;
	}

	searchKey(workspaceId: string, version: string, params: SearchParams): string {
		const canonicalParams = JSON.stringify({
			q: params.q.trim(),
			limit: params.limit,
			offset: params.offset,
		});
		const hash = createHash('sha256').update(canonicalParams).digest('hex');
		return `wsdocs:v1:workspace:${workspaceId}:v${version}:search:${hash}`;
	}

	async remember<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
		const cached = await this.read<T>(key);
		if (!cached.available) return load();
		if (cached.hit) return cached.value as T;

		const client = this.client;
		if (!client) return load();
		const lockKey = `${key}:lock`;
		const token = randomUUID();
		let acquired: boolean;
		try {
			acquired = (await client.set(lockKey, token, 'PX', this.config.lockTtlMs, 'NX')) === 'OK';
		} catch (error) {
			this.warnRedis('lock', error);
			return load();
		}

		if (acquired) {
			try {
				const secondRead = await this.read<T>(key);
				if (!secondRead.available) return await load();
				if (secondRead.hit) return secondRead.value as T;
				const value = await load();
				await this.write(key, value, ttlSeconds);
				return value;
			} finally {
				await this.releaseLock(lockKey, token);
			}
		}

		for (const pauseMs of [75, 150, 225]) {
			await delay(pauseMs);
			const retry = await this.read<T>(key);
			if (!retry.available) return load();
			if (retry.hit) return retry.value as T;
		}
		return load();
	}

	async invalidateWorkspace(workspaceId: string): Promise<void> {
		const client = this.client;
		if (!client || !(await this.ensureConnected())) return;
		try {
			await client.incr(this.workspaceVersionKey(workspaceId));
		} catch (error) {
			this.warnRedis('invalidate', error);
		}
	}

	async onModuleDestroy(): Promise<void> {
		this.closing = true;
		const client = this.client;
		if (!client) return;
		if (client.status === 'end') return;
		if (client.status === 'ready') {
			try {
				await this.waitForClose(client, () => client.quit());
				return;
			} catch (error) {
				this.warnRedis('quit', error);
			}
		}
		try {
			await this.waitForClose(client, () => client.disconnect());
		} catch (error) {
			this.warnRedis('disconnect', error);
		}
	}

	private async read<T>(key: string): Promise<CacheRead<T>> {
		const client = this.client;
		if (!client || !(await this.ensureConnected())) {
			return { available: false, hit: false };
		}

		let raw: string | null;
		try {
			raw = await client.get(key);
		} catch (error) {
			this.warnRedis('get', error);
			return { available: false, hit: false };
		}
		if (raw === null) return { available: true, hit: false };

		try {
			return { available: true, hit: true, value: JSON.parse(raw) as T };
		} catch (error) {
			this.warnRedis('json', error);
			try {
				await client.del(key);
			} catch (error) {
				this.warnRedis('del', error);
			}
			return { available: true, hit: false };
		}
	}

	private async write<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
		const client = this.client;
		if (!client || !(await this.ensureConnected())) return;
		try {
			const json = JSON.stringify(value);
			if (json === undefined) return;
			await client.set(key, json, 'EX', ttlWithJitter(ttlSeconds));
		} catch (error) {
			this.warnRedis('set', error);
		}
	}

	private async releaseLock(key: string, token: string): Promise<void> {
		const client = this.client;
		if (!client || !(await this.ensureConnected())) return;
		try {
			await client.eval(releaseLockScript, 1, key, token);
		} catch (error) {
			this.warnRedis('unlock', error);
		}
	}

	private async ensureConnected(): Promise<boolean> {
		const client = this.client;
		if (!client || this.closing) return false;
		if (client.status === 'ready') return true;
		if (this.connectionPromise) return this.connectionPromise;
		if (Date.now() < this.nextConnectAt) return false;

		this.connectionPromise = Promise.resolve()
			.then(() => {
				if (this.closing) return;
				return client.connect();
			})
			.then(() => !this.closing && client.status === 'ready')
			.catch((error: unknown) => {
				this.nextConnectAt = Date.now() + 1000;
				this.warnRedis('connect', error);
				return false;
			})
			.finally(() => {
				this.connectionPromise = null;
			});
		return this.connectionPromise;
	}

	private async waitForClose(client: Redis, close: () => unknown): Promise<void> {
		let timeout: ReturnType<typeof setTimeout> | undefined;
		let onEnd: () => void = () => {};
		const ended = new Promise<void>((resolve) => {
			onEnd = resolve;
			client.once('end', onEnd);
		});
		try {
			await Promise.race([
				Promise.resolve(close()).then(() => ended),
				new Promise<never>((_, reject) => {
					timeout = setTimeout(() => reject(new Error('Redis shutdown timeout')), 500);
				}),
			]);
		} finally {
			if (timeout !== undefined) clearTimeout(timeout);
			client.removeListener('end', onEnd);
		}
	}

	private warnRedis(operation: string, error: unknown): void {
		const now = Date.now();
		const lastWarning = this.lastWarningAt.get(operation);
		if (lastWarning !== undefined && now - lastWarning < 1000) return;
		this.lastWarningAt.set(operation, now);

		const name = error instanceof Error ? error.name : 'Error';
		const safeName = /^[A-Za-z][A-Za-z0-9]*Error$/.test(name) ? name : 'Error';
		const code = (error as NodeJS.ErrnoException | null)?.code;
		const safeCode = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? code : '';
		this.logger.warn(`Redis ${operation}: ${safeName}${safeCode ? ` ${safeCode}` : ''}`);
	}
}
