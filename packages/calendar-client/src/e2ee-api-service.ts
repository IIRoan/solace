import type { Schema } from "@workspace/api-contracts";
import type { ApiResponse, HttpClient, RequestOptions } from "./http-client";

export type E2eeBootstrapResponse = ApiResponse<"E2eeBootstrap">;
export type E2eeDeviceRecord = ApiResponse<"EncryptionDevice">;
export type E2eePasswordRecord = ApiResponse<"PasswordEnvelope">;

/** The account's devices and password envelope; keys reach the server only wrapped. */
export class E2eeApiService {
  constructor(private readonly client: HttpClient) {}

  getBootstrap(options?: RequestOptions): Promise<E2eeBootstrapResponse> {
    return this.client.get("/api/e2ee/bootstrap", options);
  }

  upsertDevice(
    device: Schema<"RegisterDeviceRequest">,
    options?: RequestOptions,
  ): Promise<E2eeDeviceRecord> {
    return this.client.put("/api/e2ee/device", { body: device, ...options });
  }

  upsertPasswordEnvelope(
    envelope: Schema<"PasswordEnvelopeRequest">,
    options?: RequestOptions,
  ): Promise<E2eePasswordRecord> {
    return this.client.put("/api/e2ee/password", {
      body: envelope,
      ...options,
    });
  }
}
