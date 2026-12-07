import { BadRequestException, UnsupportedMediaTypeException } from '@nestjs/common';
import { extname } from 'node:path';
import { CreateUploadUrlDto } from './dto/create-upload-url.dto';

export const documentFileMaxBytes = 25 * 1024 * 1024;
const allowedExtensions: ReadonlyMap<string, ReadonlySet<string>> = new Map([
	['text/plain', new Set(['.txt'])],
	['text/markdown', new Set(['.md', '.markdown'])],
	['application/pdf', new Set(['.pdf'])],
	['text/csv', new Set(['.csv'])],
]);

export function validateUpload(dto: CreateUploadUrlDto, maxBytes = documentFileMaxBytes): string {
	if (!Number.isInteger(dto.size) || dto.size < 1 || dto.size > maxBytes) {
		throw new BadRequestException(`File size must be an integer from 1 to ${maxBytes} bytes`);
	}

	const normalized = dto.fileName.normalize('NFKC');
	const name = normalized.trim();
	const hasControlCharacter = Array.from(normalized).some((character) => {
		const code = character.charCodeAt(0);
		return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
	});

	if (!name || name === '.' || name === '..' || name.length > 200) {
		throw new BadRequestException('Invalid file name');
	}
	if (/[\\/]/.test(name) || hasControlCharacter) {
		throw new BadRequestException('File name must not contain separators or control characters');
	}

	const extension = extname(name).toLowerCase();
	if (!allowedExtensions.get(dto.mimeType)?.has(extension)) {
		throw new UnsupportedMediaTypeException('MIME type and extension do not match');
	}
	return name;
}
