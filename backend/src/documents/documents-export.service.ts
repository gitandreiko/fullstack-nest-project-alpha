import { Injectable, Logger } from '@nestjs/common';
import { DocumentStatus } from '@prisma/client';
import { Request, Response } from 'express';
import { AccessPolicyService } from '../access/access-policy.service';
import { PrismaService } from '../prisma/prisma.service';

export const exportBatchSize = 500;

export interface ExportDocumentRow {
	id: string;
	projectId: string;
	title: string;
	status: DocumentStatus;
	updatedAt: Date;
	author: { name: string };
}

export function csvLine(values: Array<string | number | Date>): string {
	const fields = values.map((value) => {
		const text = value instanceof Date ? value.toISOString() : String(value);
		return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
	});
	return `${fields.join(',')}\r\n`;
}

export async function writeCsvChunk(response: Response, chunk: string, signal: AbortSignal) {
	if (signal.aborted || response.destroyed || response.writableEnded || response.write(chunk)) {
		return;
	}

	await new Promise<void>((resolve, reject) => {
		const cleanup = () => {
			response.off('drain', finish);
			response.off('close', finish);
			response.off('error', fail);
			signal.removeEventListener('abort', finish);
		};
		const finish = () => {
			cleanup();
			resolve();
		};
		const fail = (error: Error) => {
			cleanup();
			reject(error);
		};
		response.once('drain', finish);
		response.once('close', finish);
		response.once('error', fail);
		signal.addEventListener('abort', finish, { once: true });
		if (signal.aborted || response.destroyed) finish();
	});
}

@Injectable()
export class DocumentsExportService {
	private readonly logger = new Logger(DocumentsExportService.name);

	constructor(
		private readonly prisma: PrismaService,
		private readonly accessPolicy: AccessPolicyService,
	) {}

	async *iterateForExport(
		workspaceId: string,
		signal: AbortSignal,
	): AsyncIterable<ExportDocumentRow> {
		let cursor: string | undefined;
		while (!signal.aborted) {
			const rows: ExportDocumentRow[] = await this.prisma.document.findMany({
				where: { project: { workspaceId }, ...(cursor ? { id: { gt: cursor } } : {}) },
				select: {
					id: true,
					projectId: true,
					title: true,
					status: true,
					updatedAt: true,
					author: { select: { name: true } },
				},
				orderBy: { id: 'asc' },
				take: exportBatchSize,
			});
			for (const row of rows) {
				if (signal.aborted) return;
				yield row;
			}
			if (rows.length < exportBatchSize) return;
			cursor = rows[rows.length - 1].id;
		}
	}

	async export(userId: string, workspaceId: string, request: Request, response: Response) {
		await this.accessPolicy.requireWorkspace(userId, workspaceId, 'view', 'document');

		const controller = new AbortController();
		const { signal } = controller;
		const abort = () => controller.abort();
		const requestClosed = () => {
			if (request.aborted || !request.complete) abort();
		};
		request.once('aborted', abort);
		request.once('close', requestClosed);
		response.once('close', abort);

		try {
			if (request.aborted || response.destroyed) return;
			response.status(200);
			response.setHeader('content-type', 'text/csv; charset=utf-8');
			response.setHeader('content-disposition', 'attachment; filename="documents.csv"');
			await writeCsvChunk(
				response,
				'\uFEFFid,projectId,title,status,authorName,updatedAt\r\n',
				signal,
			);

			for await (const row of this.iterateForExport(workspaceId, signal)) {
				if (signal.aborted) break;
				const chunk = csvLine([
					row.id,
					row.projectId,
					row.title,
					row.status,
					row.author.name,
					row.updatedAt,
				]);
				await writeCsvChunk(response, chunk, signal);
			}
			if (!signal.aborted && !response.destroyed && !response.writableEnded) response.end();
		} catch (error) {
			if (!response.headersSent) throw error;
			const streamError = error instanceof Error ? error : new Error('Unknown CSV stream error');
			this.logger.error('CSV export failed after the response started', streamError.stack);
			if (!response.destroyed) response.destroy(streamError);
		} finally {
			request.off('aborted', abort);
			request.off('close', requestClosed);
			response.off('close', abort);
		}
	}
}
