export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');
export const S3_CLIENT = Symbol('S3_CLIENT');
export const STORAGE_CONFIG = Symbol('STORAGE_CONFIG');

export class ObjectNotFoundError extends Error {
	constructor() {
		super('Object not found');
		this.name = 'ObjectNotFoundError';
	}
}

export interface StorageConfig {
	bucket: string;
	uploadTtlSeconds: number;
	downloadTtlSeconds: number;
}

export interface ObjectHead {
	size: number;
	contentType?: string;
	etag?: string;
}

export interface ObjectStorageService {
	createUploadUrl(input: {
		objectKey: string;
		mimeType: string;
		expiresInSeconds: number;
	}): Promise<string>;
	createDownloadUrl(input: {
		objectKey: string;
		downloadName: string;
		expiresInSeconds: number;
	}): Promise<string>;
	head(objectKey: string): Promise<ObjectHead>;
	remove(objectKey: string): Promise<void>;
	list(prefix?: string): AsyncIterable<string>;
}
