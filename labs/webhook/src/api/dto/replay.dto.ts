import { IsBoolean, IsOptional } from 'class-validator';

export class ReplayDto {
  @IsOptional()
  @IsBoolean()
  clearFailMode?: boolean;
}
