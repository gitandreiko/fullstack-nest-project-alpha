import {
	DeleteObjectCommand,
	GetObjectCommand,
	HeadObjectCommand,
	ListObjectsV2Command,
	PutObjectCommand,
	S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import {
	ObjectHead,
	ObjectNotFoundError,
	ObjectStorageService,
	S3_CLIENT,
	STORAGE_CONFIG,
	StorageConfig,
} from './storage.tokens';

export function contentDisposition(downloadName: string): string {
	if (/[\r\n]/.test(downloadName)) throw new Error('Invalid download name');
	const fallback = downloadName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
	const encoded = encodeURIComponent(downloadName).replace(
		/[!'()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

@Injectable()
export class S3ObjectStorageService implements ObjectStorageService, OnModuleDestroy {
	constructor(
		@Inject(S3_CLIENT) private readonly s3: S3Client,
		@Inject(STORAGE_CONFIG) private readonly config: StorageConfig,
	) {}

	createUploadUrl({
		objectKey,
		mimeType,
		expiresInSeconds,
	}: Parameters<ObjectStorageService['createUploadUrl']>[0]): Promise<string> {
		return getSignedUrl(
			this.s3,
			new PutObjectCommand({ Bucket: this.config.bucket, Key: objectKey, ContentType: mimeType }),
			{ expiresIn: expiresInSeconds, signableHeaders: new Set(['content-type']) },
		);
	}

	createDownloadUrl({
		objectKey,
		downloadName,
		expiresInSeconds,
	}: Parameters<ObjectStorageService['createDownloadUrl']>[0]): Promise<string> {
		return getSignedUrl(
			this.s3,
			new GetObjectCommand({
				Bucket: this.config.bucket,
				Key: objectKey,
				ResponseContentDisposition: contentDisposition(downloadName),
			}),
			{ expiresIn: expiresInSeconds },
		);
	}

	async head(objectKey: string): Promise<ObjectHead> {
		try {
			const result = await this.s3.send(
				new HeadObjectCommand({ Bucket: this.config.bucket, Key: objectKey }),
			);
			return {
				size: result.ContentLength ?? -1,
				contentType: result.ContentType,
				etag: result.ETag?.replace(/^"(.*)"$/, '$1'),
			};
		} catch (error) {
			if (isStorageNotFound(error)) throw new ObjectNotFoundError();
			throw error;
		}
	}

	async remove(objectKey: string): Promise<void> {
		try {
			await this.s3.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: objectKey }));
		} catch (error) {
			if (!isStorageNotFound(error)) throw error;
		}
	}

	async *list(prefix?: string): AsyncIterable<string> {
		let continuationToken: string | undefined;
		do {
			const page = await this.s3.send(
				new ListObjectsV2Command({
					Bucket: this.config.bucket,
					Prefix: prefix,
					ContinuationToken: continuationToken,
				}),
			);
			for (const { Key } of page.Contents ?? []) {
				if (Key) yield Key;
			}
			continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
		} while (continuationToken);
	}

	onModuleDestroy(): void {
		this.s3.destroy();
	}
}

function isStorageNotFound(error: unknown): boolean {
	if (typeof error !== 'object' || error === null) return false;
	const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
	return (
		candidate.name === 'NotFound' ||
		candidate.name === 'NoSuchKey' ||
		candidate.$metadata?.httpStatusCode === 404
	);
}
