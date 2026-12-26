import type { Schema } from "@workspace/api-contracts";
import {
  HttpClient,
  type ApiResponse,
  type RequestOptions,
} from "./http-client";

export class AccountApiService {
  private signupConfigRequest: Promise<Schema<"SignupConfig">> | null = null;

  constructor(private readonly client: HttpClient) {}

  getSignupConfig(): Promise<Schema<"SignupConfig">> {
    if (!this.signupConfigRequest) {
      this.signupConfigRequest = this.client
        .get("/api/account/signup-config")
        .finally(() => {
          this.signupConfigRequest = null;
        });
    }
    return this.signupConfigRequest;
  }

  async checkEmailAvailability(
    email: string,
  ): Promise<Schema<"EmailAvailability">> {
    return this.client.get("/api/account/email-availability", {
      query: { email },
    });
  }

  async getAuthStatus(): Promise<Schema<"AuthStatus">> {
    // The API answers no-store; asking for it here makes Chrome repeat the preflight on every load.
    return this.client.get("/api/account/auth-status", {
      retries: 0,
      timeout: 2_000,
    });
  }

  getRecoveryKit(): Promise<ApiResponse<"RecoveryKitStatus">> {
    return this.client.get("/api/e2ee/recovery-kit", { cache: "no-store" });
  }

  putRecoveryKit(
    request: Schema<"RecoveryKitRequest">,
    options?: RequestOptions,
  ): Promise<ApiResponse<"RecoveryKitStatus">> {
    return this.client.put("/api/e2ee/recovery-kit", {
      body: request,
      ...options,
      retries: 0,
    });
  }

  deleteRecoveryKit(): Promise<ApiResponse<"SuccessMessage">> {
    return this.client.delete("/api/e2ee/recovery-kit", { retries: 0 });
  }
}
