import type { Schema } from "@workspace/api-contracts";
import type { ApiResponse, HttpClient } from "./http-client";

export type InviteRecord = ApiResponse<"Invite">;

export type ValidateInviteTokenResponse = Schema<"InviteValidation">;

export type ClaimInviteResponse = Schema<"InviteClaimResult">;

export class InviteApiService {
  constructor(private readonly client: HttpClient) {}

  async listInvites(): Promise<ApiResponse<"InviteList">> {
    return this.client.get("/api/invites");
  }

  async createInvite(email: string): Promise<InviteRecord> {
    return this.client.post("/api/invites", {
      body: {
        email,
      },
    });
  }

  async revokeInvite(id: string): Promise<Schema<"SuccessFlag">> {
    return this.client.delete("/api/invites/{id}", { path: { id } });
  }

  async validateInviteToken(
    token: string,
  ): Promise<ValidateInviteTokenResponse> {
    return this.client.get("/api/account/invite/validate", {
      query: { token },
    });
  }

  async claimInviteToken(
    token: string,
    chosenEmail: string,
  ): Promise<ClaimInviteResponse> {
    return this.client.post("/api/account/invite/claim", {
      body: { token, chosenEmail },
    });
  }
}
