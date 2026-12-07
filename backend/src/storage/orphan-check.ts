import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { DocumentFilesService } from '../document-files/document-files.service';

async function main() {
	const { values } = parseArgs({
		options: {
			apply: { type: 'boolean', default: false },
			prefix: { type: 'string' },
		},
	});
	const app = await NestFactory.createApplicationContext(AppModule, {
		abortOnError: false,
		logger: false,
	});
	try {
		const counts = await app.get(DocumentFilesService).checkOrphans({
			apply: values.apply,
			prefix: values.prefix,
		});
		console.log(JSON.stringify(counts));
	} finally {
		await app.close();
	}
}

void main().catch(() => {
	console.error('Orphan check failed. Apply requires a workspace-scoped prefix.');
	process.exitCode = 1;
});
