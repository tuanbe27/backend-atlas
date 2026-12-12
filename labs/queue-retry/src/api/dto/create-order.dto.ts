import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateOrderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  orderId!: string;

  @IsOptional()
  @IsString()
  failMode?: string;
}
