import {
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentFile, DocumentFileStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AccessPolicyService } from '../access/access-policy.service';
import { PrismaService } from '../prisma/prisma.service';
import {
	OBJECT_STORAGE,
	ObjectNotFoundError,
	ObjectStorageService,
	STORAGE_CONFIG,
	StorageConfig,
} from '../storage/storage.tokens';
import { CreateUploadUrlDto } from './dto/create-upload-url.dto';
import { documentFileMaxBytes, validateUpload } from './upload-validation';

function publicFile(file: DocumentFile) {
	return {
		id: file.id,
		documentId: file.documentId,
		originalName: file.originalName,
		mimeType: file.mimeType,
		size: file.size,
		etag: file.etag,
		status: file.status,
		createdAt: file.createdAt.toISOString(),
		updatedAt: file.updatedAt.toISOString(),
	};
}

@Injectable()
export class DocumentFilesService {
	private readonly maxBytes: number;

	constructor(
		private readonly prisma: PrismaService,
		private readonly accessPolicy: AccessPolicyService,
		@Inject(OBJECT_STORAGE) private readonly storage: ObjectStorageService,
		@Inject(STORAGE_CONFIG) private readonly storageConfig: StorageConfig,
		config: ConfigService,
	) {
		const maxBytes = Number(config.get<string>('DOCUMENT_FILE_MAX_BYTES') ?? documentFileMaxBytes);
		if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > documentFileMaxBytes) {
			throw new Error(
				`DOCUMENT_FILE_MAX_BYTES must be an integer from 1 to ${documentFileMaxBytes}`,
			);
		}
		this.maxBytes = maxBytes;
	}

	async list(userId: string, documentId: string) {
		await this.accessPolicy.requireDocument(userId, documentId, 'view');
		const files = await this.prisma.documentFile.findMany({
			where: { documentId },
			orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
		});
		return files.map(publicFile);
	}

	capabilities(userId: string, documentId: string) {
		return this.accessPolicy.documentCapabilities(userId, documentId);
	}

	async createUploadUrl(userId: string, documentId: string, dto: CreateUploadUrlDto) {
		const document = await this.accessPolicy.requireDocument(userId, documentId, 'update');
		const originalName = validateUpload(dto, this.maxBytes);
		const objectKey = `workspaces/${document.project.workspaceId}/documents/${documentId}/${randomUUID()}`;

		const file = await this.prisma.documentFile.create({
			data: { documentId, originalName, objectKey, mimeType: dto.mimeType, size: dto.size },
		});
		const expiresInSeconds = this.storageConfig.uploadTtlSeconds;
		const uploadUrl = await this.storage.createUploadUrl({
			objectKey: file.objectKey,
			mimeType: file.mimeType,
			expiresInSeconds,
		});

		return { file: publicFile(file), uploadUrl, expiresInSeconds };
	}

	async complete(userId: string, documentId: string, fileId: string) {
		await this.accessPolicy.requireDocument(userId, documentId, 'update');
		const file = await this.requireFile(documentId, fileId);
		if (file.status === DocumentFileStatus.READY) return publicFile(file);
		if (file.status !== DocumentFileStatus.PENDING) {
			throw new ConflictException('File is not pending');
		}

		let head;
		try {
			head = await this.storage.head(file.objectKey);
		} catch (error) {
			if (error instanceof ObjectNotFoundError) {
				throw new UnprocessableEntityException('Uploaded object does not exist');
			}
			throw error;
		}

		const contentType = head.contentType?.split(';', 1)[0].trim().toLowerCase();
		if (head.size !== file.size || contentType !== file.mimeType.toLowerCase()) {
			throw new UnprocessableEntityException('Uploaded object metadata does not match');
		}

		await this.prisma.documentFile.updateMany({
			where: {
				id: file.id,
				documentId,
				objectKey: file.objectKey,
				status: DocumentFileStatus.PENDING,
			},
			data: { status: DocumentFileStatus.READY, etag: head.etag ?? null },
		});
		const current = await this.requireFile(documentId, fileId);
		if (current.status !== DocumentFileStatus.READY) {
			throw new ConflictException('File is no longer pending');
		}
		return publicFile(current);
	}

	async createDownloadUrl(userId: string, documentId: string, fileId: string) {
		await this.accessPolicy.requireDocument(userId, documentId, 'view');
		const file = await this.requireFile(documentId, fileId);
		if (file.status !== DocumentFileStatus.READY) {
			throw new ConflictException('File is not ready');
		}

		const expiresInSeconds = this.storageConfig.downloadTtlSeconds;
		const downloadUrl = await this.storage.createDownloadUrl({
			objectKey: file.objectKey,
			downloadName: file.originalName,
			expiresInSeconds,
		});
		return { downloadUrl, expiresInSeconds };
	}

	async remove(userId: string, documentId: string, fileId: string): Promise<void> {
		await this.accessPolicy.requireDocument(userId, documentId, 'update');
		const relation = { id: fileId, documentId };

		while (true) {
			const file = await this.prisma.documentFile.findUnique({ where: relation });
			if (!file) {
				const exists = await this.prisma.documentFile.findUnique({
					where: { id: fileId },
					select: { id: true },
				});
				if (exists) throw new NotFoundException();
				return;
			}

			const storedObject = { ...relation, objectKey: file.objectKey };
			if (file.status !== DocumentFileStatus.DELETING) {
				const claimed = await this.prisma.documentFile.updateMany({
					where: { ...storedObject, status: file.status },
					data: { status: DocumentFileStatus.DELETING },
				});
				if (claimed.count === 0) continue;
			}

			await this.deleteClaimedFile(file);
			return;
		}
	}

	async cleanupStalePending(cutoff: Date, fileIds?: string[]): Promise<{ removed: number }> {
		let removed = 0;
		let afterId: string | undefined;
		const batchSize = 100;
		while (true) {
			const files: DocumentFile[] = await this.prisma.documentFile.findMany({
				where: {
					id: { in: fileIds, gt: afterId },
					OR: [
						{ status: DocumentFileStatus.PENDING, createdAt: { lt: cutoff } },
						{ status: DocumentFileStatus.DELETING },
					],
				},
				orderBy: { id: 'asc' },
				take: batchSize,
			});

			for (const file of files) {
				if (file.status === DocumentFileStatus.PENDING) {
					const claimed = await this.prisma.documentFile.updateMany({
						where: {
							id: file.id,
							objectKey: file.objectKey,
							status: DocumentFileStatus.PENDING,
							createdAt: { lt: cutoff },
						},
						data: { status: DocumentFileStatus.DELETING },
					});
					if (claimed.count === 0) continue;
				}
				removed += await this.deleteClaimedFile(file);
			}

			if (files.length < batchSize) return { removed };
			afterId = files[files.length - 1].id;
		}
	}

	async checkOrphans({ apply, prefix = 'workspaces/' }: { apply: boolean; prefix?: string }) {
		const scoped = /^workspaces\/[a-zA-Z0-9_-]+\//.test(prefix);
		if (!scoped && prefix !== 'workspaces/') {
			throw new Error('Orphan check requires an object namespace prefix');
		}
		if (apply && !scoped) throw new Error('Orphan apply requires a workspace-scoped prefix');

		const counts = { scanned: 0, orphans: 0, removed: 0 };
		let keys: string[] = [];
		const inspectBatch = async () => {
			const rows = await this.prisma.documentFile.findMany({
				where: { objectKey: { in: keys } },
				select: { objectKey: true },
			});
			const known = new Set(rows.map(({ objectKey }) => objectKey));
			for (const key of keys) {
				if (known.has(key)) continue;
				counts.orphans++;
				if (apply) {
					await this.storage.remove(key);
					counts.removed++;
				}
			}
			keys = [];
		};

		for await (const key of this.storage.list(prefix)) {
			if (!key.startsWith(prefix)) throw new Error('Storage returned a key outside the prefix');
			counts.scanned++;
			keys.push(key);
			if (keys.length === 500) await inspectBatch();
		}
		if (keys.length > 0) await inspectBatch();
		return counts;
	}

	private async deleteClaimedFile(file: DocumentFile): Promise<number> {
		await this.storage.remove(file.objectKey);
		const deleted = await this.prisma.documentFile.deleteMany({
			where: {
				id: file.id,
				documentId: file.documentId,
				objectKey: file.objectKey,
				status: DocumentFileStatus.DELETING,
			},
		});
		return deleted.count;
	}

	private async requireFile(documentId: string, fileId: string) {
		const file = await this.prisma.documentFile.findUnique({ where: { id: fileId, documentId } });
		if (!file) throw new NotFoundException();
		return file;
	}
}
