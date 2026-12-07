import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { DocumentFilesService } from '../document-files/document-files.service';

async function main() {
	const app = await NestFactory.createApplicationContext(AppModule, {
		abortOnError: false,
		logger: false,
	});
	try {
		const config = app.get(ConfigService);
		const hours = Number(config.get<string>('DOCUMENT_FILE_PENDING_TTL_HOURS') ?? 24);
		const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000);
		if (!Number.isSafeInteger(hours) || hours < 1 || Number.isNaN(cutoff.getTime())) {
			throw new Error('Invalid DOCUMENT_FILE_PENDING_TTL_HOURS');
		}
		const { removed } = await app.get(DocumentFilesService).cleanupStalePending(cutoff);
		console.log(`Removed file records: ${removed}`);
	} finally {
		await app.close();
	}
}

void main().catch(() => {
	console.error('Pending file cleanup failed.');
	process.exitCode = 1;
});
