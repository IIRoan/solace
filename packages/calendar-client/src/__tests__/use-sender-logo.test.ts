import { describe, expect, it, jest } from "@jest/globals";
import { senderLogoDomainFor } from "@workspace/calendar-core";
import { senderLogoBrands } from "../sender-logo-domains";
import { resolveSenderLogo } from "../use-sender-logo";

function domainFor(email: string, dmarc: string, forward = false) {
  return senderLogoDomainFor(email, {
    from: [{ email }],
    "header:Authentication-Results:asText:all": [`mx.solace.test; dmarc=${dmarc} policy.dmarc=reject`],
    "header:X-Solace-SimpleLogin:asText": forward ? "forward" : null,
  });
}

describe("sender logo lookup", () => {
  it("uses different local images for authenticated BoardGameGeek, GitHub, Twitch and Solace mail without a network lookup", async () => {
    const api = { getMailSenderLogo: jest.fn(async () => null) };
    const logos = new Set<string | null>();
    for (const domain of ["boardgamegeek.com", "github.com", "twitch.tv", "solace.onl"]) {
      const sender = domainFor(`noreply@${domain}`, `pass header.from=${domain}`);
      const logo = await resolveSenderLogo(api, sender);
      expect(logo).toMatch(/^data:image\/webp;base64,UklGR/);
      logos.add(logo);
    }
    expect(logos.size).toBe(4);
    expect(api.getMailSenderLogo).not.toHaveBeenCalled();
  });

  it("uses the same artwork for BoardGameGeek's authenticated mail subdomain and main domain", async () => {
    const api = { getMailSenderLogo: jest.fn(async () => null) };
    const mail = domainFor("noreply@mail.boardgamegeek.com", "pass header.from=mail.boardgamegeek.com");
    const logo = await resolveSenderLogo(api, mail);
    expect(logo).toBeTruthy();
    expect(logo).toBe(await resolveSenderLogo(api, "boardgamegeek.com"));
    expect(api.getMailSenderLogo).not.toHaveBeenCalled();
  });

  it("uses the listed company's artwork for authenticated mail subdomains", async () => {
    const api = { getMailSenderLogo: jest.fn(async () => null) };
    for (const parent of ["github.com", "twitch.tv", "vinted.nl"]) {
      const domain = `mail.${parent}`;
      const sender = domainFor(`notify@${domain}`, `pass header.from=${domain}`);
      expect(sender).toBe(domain);
      expect(await resolveSenderLogo(api, sender)).toBe(await resolveSenderLogo(api, parent));
    }
    expect(api.getMailSenderLogo).not.toHaveBeenCalled();
  });

  it("keeps explicit mail domains even if their parent is not listed", async () => {
    const api = { getMailSenderLogo: jest.fn(async () => null) };
    const { default: logos } = await import("../sender-logos.json");
    expect(await resolveSenderLogo(api, "mail.instagram.com")).toBe(logos.instagram);
    expect(api.getMailSenderLogo).not.toHaveBeenCalled();
  });

  it("reserves the Solace mark for the exact system domain", async () => {
    const api = { getMailSenderLogo: jest.fn(async () => "unexpected") };
    const sender = domainFor("noreply@mail.solace.onl", "pass header.from=mail.solace.onl");
    expect(await resolveSenderLogo(api, sender)).toBeNull();
    expect(api.getMailSenderLogo).not.toHaveBeenCalled();
  });

  it("does not grant a bundled logo to a failed, unrelated or forwarded sender", async () => {
    const api = { getMailSenderLogo: jest.fn(async () => null) };
    const email = "noreply@github.com";
    for (const domain of [
      domainFor(email, "fail header.from=github.com"),
      domainFor(email, "pass header.from=other.example"),
      domainFor(email, "pass header.from=github.com", true),
      domainFor("notify@mail.github.com", "pass header.from=github.com"),
      domainFor("notify@mail.github.com", "fail header.from=mail.github.com"),
      domainFor("notify@mail.github.com", "pass header.from=mail.github.com", true),
    ]) {
      expect(await resolveSenderLogo(api, domain)).toBeNull();
    }
    expect(api.getMailSenderLogo).not.toHaveBeenCalled();
  });

  it("keeps the original domain for BIMI when there is no bundled match", async () => {
    const api = { getMailSenderLogo: jest.fn(async (domain: string) => domain === "wise.com" ? "verified" : null) };
    for (const domain of [
      "tenant.github.com",
      "mail.tenant.github.com",
      "mail.mail.boardgamegeek.com",
      "mail.github.com.example",
      "mail.notgithub.com",
      "mail.unknown.example",
      "github.com.example",
      "notgithub.com",
      "other.boardgamegeek.com",
      "mail.boardgamegeek.com.example",
      "gmail.com",
    ]) {
      expect(await resolveSenderLogo(api, domain)).toBeNull();
      expect(api.getMailSenderLogo).toHaveBeenLastCalledWith(domain);
    }
    expect(await resolveSenderLogo(api, "wise.com")).toBe("verified");
  });

  it("ships just the images named by the domain list", async () => {
    const { default: logos } = await import("../sender-logos.json");
    expect(new Set(Object.keys(logos))).toEqual(new Set(senderLogoBrands.values()));
    for (const logo of Object.values(logos)) {
      expect(logo).toMatch(/^data:image\/webp;base64,UklGR/);
    }
  });
});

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
