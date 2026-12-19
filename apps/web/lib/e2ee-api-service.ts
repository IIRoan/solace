import { HttpClient, type RequestOptions } from "@workspace/calendar-client";
import { httpClient } from "./api-clients";
import type {
  E2eeBootstrapResponse,
  E2eeDeviceRecord,
  E2eePasswordRecord,
  UpsertE2eeDeviceRequest,
  UpsertE2eePasswordRequest,
} from "@workspace/calendar-core";

export class E2eeApiService {
  constructor(private readonly client: HttpClient = httpClient) {}

  async getBootstrap(options?: RequestOptions): Promise<E2eeBootstrapResponse> {
    return this.client.get<E2eeBootstrapResponse>(
      "/api/e2ee/bootstrap",
      options,
    );
  }

  async upsertDevice(
    request: UpsertE2eeDeviceRequest,
    options?: RequestOptions,
  ): Promise<E2eeDeviceRecord> {
    return this.client.put<E2eeDeviceRecord>(
      "/api/e2ee/device",
      request,
      options,
    );
  }

  async upsertPasswordEnvelope(
    request: UpsertE2eePasswordRequest,
    options?: RequestOptions,
  ): Promise<E2eePasswordRecord> {
    return this.client.put<E2eePasswordRecord>(
      "/api/e2ee/password",
      request,
      options,
    );
  }
}

export const e2eeApiService = new E2eeApiService();
