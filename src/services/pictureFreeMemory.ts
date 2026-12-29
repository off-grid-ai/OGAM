import { hardwareService } from './hardware';

/**
 * The free memory every picture check reads, in MB: the load gate, and through it the picks, Auto Setup and the
 * download warning. Chat, video and voice read hardwareService themselves. A better reading for pictures goes here.
 */
export function pictureFreeMemoryMB(): number {
  return hardwareService.getAvailableMemoryGB() * 1024;
}
