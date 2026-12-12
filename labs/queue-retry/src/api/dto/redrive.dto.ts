import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class RedriveDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderId?: string;

  @IsOptional()
  @Matches(/^(none|transient:\d+|permanent|crash-after-write|skip-delete)$/)
  failMode?: string;
}
