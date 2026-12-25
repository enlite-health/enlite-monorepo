import { Result } from '@shared/utils/Result';
import { isInstallationId, isUuid } from '../domain/WorkerDevice';
import type { ReplacedDeviceDirectory } from '../ports/WorkerDeviceRepository';

/** Serves the BFF: the key and revocation instant of a replaced phone, or null. The BFF owns the drain window. */
export class GetReplacedDevice {
  constructor(private readonly devices: ReplacedDeviceDirectory) {}

  async execute(input: { workerId: string; installationId: string }): Promise<Result<{ publicKey: string; revokedAt: Date } | null>> {
    if (!isUuid(input.workerId)) return Result.fail('INVALID_WORKER_ID');
    if (!isInstallationId(input.installationId)) return Result.fail('INVALID_INSTALLATION_ID');
    try {
      return Result.ok(await this.devices.findReplaced(input.workerId, input.installationId));
    } catch {
      return Result.fail('GET_REPLACED_DEVICE_FAILED');
    }
  }
}
