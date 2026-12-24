import { QueryClient } from "@tanstack/react-query";
import type { ComposeRequest } from "./compose-request";
import { findOutgoingDraft, forgetOutgoingMessage, holdOutgoingMessage, waitingOutgoingRequest } from "./outgoing-messages";

jest.mock("@workspace/native-core/lib/session-data-lifecycle", () => ({ subscribeSessionDataScope: jest.fn() }));

const failed = (draftId: string): ComposeRequest => ({
  restore: { fields: { to: "peer@solace.test", cc: "", bcc: "", subject: "Plans", body: "Hi", htmlBody: "" }, attachments: [], draftId, replyContext: null },
});

const queryClient = new QueryClient();
afterEach(() => queryClient.clear());

it("counts a message that is held again as unsaved work once, and no longer when it is let go", async () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const again = failed("draft-2");
  holdOutgoingMessage(queryClient, "compose:one", failed("draft-1"));
  holdOutgoingMessage(queryClient, "compose:one", again);
  await settle();
  expect(queryClient.isMutating()).toBe(1);
  expect(waitingOutgoingRequest("compose:one")).toBe(again);
  expect(findOutgoingDraft("draft-1")).toBe(findOutgoingDraft("draft-2"));
  forgetOutgoingMessage("compose:one");
  await settle();
  expect(queryClient.isMutating()).toBe(0);
});
