/**
 * Rota #384 (`POST /api/admin/workers/:workerId/device/revoke`) — porta do push FCM (card #72, T287).
 * O remetente de push vem de FORA (`fromPool(pool, push)`); o adapter real `FcmPushSender` só nasce na montagem (`src/index.ts`).
 * FCM é canal real (push no celular de uma pessoa): aqui NADA toca Firebase. Os adapters de banco/KMS/Firebase Auth são mockados
 * no módulo; o `FcmPushSender` também, e o teste exige 0 construção dele.
 */
import type { Pool } from 'pg';
import type { Request, Response } from 'express';
import { WIPE_ORDER } from '../../../domain/WorkerDevice';
import type { PushSender } from '../../../ports/PushSender';

const DEVICE_ID = '11111111-1111-4111-8111-111111111111';
const WORKER_ID = '22222222-2222-4222-8222-222222222222';
const FCM_TOKEN = 'fcm-token-sintetico';

const mockFcmCtor = jest.fn();
jest.mock('../../../infrastructure/FcmPushSender', () => ({
  FcmPushSender: jest.fn().mockImplementation(() => {
    mockFcmCtor();
    return { send: jest.fn().mockResolvedValue(true) };
  }),
}));
jest.mock('../../../infrastructure/FirebaseSessionRevoker', () => ({
  FirebaseSessionRevoker: jest.fn().mockImplementation(() => ({ revokeRefreshTokens: jest.fn().mockResolvedValue(undefined) })),
}));
jest.mock('../../../infrastructure/KmsTokenCipher', () => ({
  KmsTokenCipher: jest.fn().mockImplementation(() => ({ decrypt: jest.fn().mockResolvedValue('fcm-token-sintetico'), encrypt: jest.fn() })),
}));
jest.mock('../../../infrastructure/PgWorkerDeviceRepository', () => ({
  PgWorkerDeviceRepository: jest.fn().mockImplementation(() => ({
    revokeActive: jest.fn().mockResolvedValue({ deviceId: '11111111-1111-4111-8111-111111111111', fcmTokenEnc: 'enc' }),
    findAuthUid: jest.fn().mockResolvedValue('uid-1'),
  })),
}));

import { WorkerDeviceController } from '../WorkerDeviceController';

function fakeRes() {
  const res = { statusCode: 200, body: undefined as unknown, status: jest.fn(), json: jest.fn() };
  res.status.mockImplementation((c: number) => { res.statusCode = c; return res; });
  res.json.mockImplementation((b: unknown) => { res.body = b; return res; });
  return res;
}

describe('WorkerDeviceController.fromPool — porta do push FCM (rota #384)', () => {
  it('usa o remetente INJETADO: 1 chamada ao stub com a ordem de apagar, 0 construção do FcmPushSender real', async () => {
    const send = jest.fn().mockResolvedValue(true);
    const stub: PushSender = { send };
    const controller = WorkerDeviceController.fromPool({} as Pool, stub);

    const res = fakeRes();
    const req = { params: { workerId: WORKER_ID }, user: { uid: 'operador-1' } } as unknown as Request;
    await controller.revoke(req, res as unknown as Response);

    // Contagem lida DEPOIS do handler e sem nenhum mockClear: construção dentro de fromPool OU do handler apareceria aqui.
    expect(mockFcmCtor).toHaveBeenCalledTimes(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ token: FCM_TOKEN, order: WIPE_ORDER, deviceId: DEVICE_ID });
    expect(res.body).toEqual({ success: true, data: { deviceId: DEVICE_ID, sessionsRevoked: true, pushSent: true } });
  });

  it('mesmo tratamento de erro: stub que recusa (false) vira pushSent=false, sem derrubar a rota', async () => {
    const stub: PushSender = { send: jest.fn().mockResolvedValue(false) };
    const controller = WorkerDeviceController.fromPool({} as Pool, stub);

    const res = fakeRes();
    const req = { params: { workerId: WORKER_ID }, user: { uid: 'operador-1' } } as unknown as Request;
    await controller.revoke(req, res as unknown as Response);

    expect(mockFcmCtor).toHaveBeenCalledTimes(0);
    expect(res.body).toEqual({ success: true, data: { deviceId: DEVICE_ID, sessionsRevoked: true, pushSent: false } });
  });
});
