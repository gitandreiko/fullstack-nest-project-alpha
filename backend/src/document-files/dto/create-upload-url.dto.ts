import { IsInt, IsString, Min, MinLength } from 'class-validator';

export class CreateUploadUrlDto {
	@IsString()
	@MinLength(1)
	declare fileName: string;

	@IsString()
	@MinLength(1)
	declare mimeType: string;

	@IsInt()
	@Min(1)
	declare size: number;
}
