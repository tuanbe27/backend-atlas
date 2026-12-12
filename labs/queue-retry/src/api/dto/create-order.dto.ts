import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateOrderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  orderId!: string;

  @IsOptional()
  @Matches(/^(none|transient:\d+|permanent|crash-after-write|skip-delete)$/)
  failMode?: string;
}
