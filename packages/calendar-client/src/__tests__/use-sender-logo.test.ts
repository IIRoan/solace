import { describe, expect, it, jest } from "@jest/globals";
import { senderLogoDomainFor } from "@workspace/calendar-core";

import { resolveSenderLogo } from "../use-sender-logo";

describe("Solace sender artwork", () => {
  it("uses the bundled mark only after an enforcing DMARC pass for the system mailbox", async () => {
    const api = { getMailSenderLogo: jest.fn(async () => null) };
    const logo = (email: string, results: string[]) =>
      resolveSenderLogo(api, senderLogoDomainFor(email, {
        from: [{ email }],
        "header:Authentication-Results:asText:all": results,
      }));
    const pass = ["mx.solace.onl; dkim=pass header.d=solace.onl; dmarc=pass header.from=solace.onl policy.dmarc=reject"];
    expect(await logo("noreply@solace.onl", pass)).toMatch(/^data:image\/webp;base64,UklGR/);
    expect(await logo("person@solace.onl", pass)).toBeNull();
    expect(await logo("noreply@solace.onl", [])).toBeNull();
    expect(api.getMailSenderLogo).not.toHaveBeenCalled();
    await resolveSenderLogo(api, "other.example");
    expect(api.getMailSenderLogo).toHaveBeenCalledWith("other.example");
  });
});
