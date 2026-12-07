import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { AuthenticatedRequest } from '../../auth/authenticated-request';
import { JwtAuth } from '../../auth/decorators/jwt-auth.decorator';
import { DocumentFilesService } from '../document-files.service';
import { CreateUploadUrlDto } from '../dto/create-upload-url.dto';

@JwtAuth()
@Controller('documents/:documentId/files')
export class DocumentFilesController {
	constructor(private readonly files: DocumentFilesService) {}

	@Get()
	list(@Param('documentId') documentId: string, @Req() request: AuthenticatedRequest) {
		return this.files.list(request.user.sub, documentId);
	}

	@Get('capabilities')
	capabilities(@Param('documentId') documentId: string, @Req() request: AuthenticatedRequest) {
		return this.files.capabilities(request.user.sub, documentId);
	}

	@Post('upload-url')
	createUploadUrl(
		@Param('documentId') documentId: string,
		@Body() dto: CreateUploadUrlDto,
		@Req() request: AuthenticatedRequest,
	) {
		return this.files.createUploadUrl(request.user.sub, documentId, dto);
	}

	@Post(':fileId/complete')
	@HttpCode(200)
	complete(
		@Param('documentId') documentId: string,
		@Param('fileId') fileId: string,
		@Req() request: AuthenticatedRequest,
	) {
		return this.files.complete(request.user.sub, documentId, fileId);
	}

	@Get(':fileId/download-url')
	createDownloadUrl(
		@Param('documentId') documentId: string,
		@Param('fileId') fileId: string,
		@Req() request: AuthenticatedRequest,
	) {
		return this.files.createDownloadUrl(request.user.sub, documentId, fileId);
	}

	@Delete(':fileId')
	@HttpCode(204)
	remove(
		@Param('documentId') documentId: string,
		@Param('fileId') fileId: string,
		@Req() request: AuthenticatedRequest,
	) {
		return this.files.remove(request.user.sub, documentId, fileId);
	}
}
