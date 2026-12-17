import { IsBoolean, IsDateString, IsIn, IsOptional } from 'class-validator';

export class ChangePostDateDto {
  @IsDateString()
  date: string;

  // schedule: move the post and requeue it (restarts its workflow)
  // update: only change the stored date, the workflow is not touched
  @IsOptional()
  @IsIn(['schedule', 'update'])
  action?: 'schedule' | 'update';

  @IsOptional()
  @IsBoolean()
  republish?: boolean;
}
