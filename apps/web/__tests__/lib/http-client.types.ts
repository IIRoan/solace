import type { HttpClient } from "@workspace/calendar-client";

/** Compiled, never run: each `@ts-expect-error` fails the typecheck once the client accepts that call. */
export async function refusedCalls(client: HttpClient) {
  const id = "event-1";
  const encryptedContent = "sealed";
  const eventWithTitle = { encryptedContent, title: "Dentist" };

  // @ts-expect-error a path the API does not serve
  await client.get("/api/evnts");
  // @ts-expect-error a method the path does not answer
  await client.post("/api/events/{id}", { path: { id } });
  // @ts-expect-error a missing path parameter
  await client.get("/api/events/{id}");
  await client.get("/api/events", {
    // @ts-expect-error a missing query parameter
    query: { start: "2026-06-01T00:00:00.000Z" },
  });
  await client.delete("/api/calendars/{id}", {
    path: { id },
    // @ts-expect-error a misspelled query parameter
    query: { acton: "move_events" },
  });
  // @ts-expect-error a missing body
  await client.post("/api/calendars");
  // @ts-expect-error a body on a GET
  await client.get("/api/calendars", { body: {} });
  await client.put("/api/events/{id}", {
    path: { id },
    // @ts-expect-error a readable title, written out
    body: { encryptedContent, title: "Dentist" },
  });
  // @ts-expect-error a readable title, hidden in a variable
  await client.put("/api/events/{id}", { path: { id }, body: eventWithTitle });
  await client.put("/api/events/{id}", {
    path: { id },
    // @ts-expect-error a readable title, spread in
    body: { ...eventWithTitle, allDay: true },
  });
}

export async function acceptedCalls(client: HttpClient): Promise<Date> {
  const id = "event-1";
  await client.get("/api/calendars");
  await client.get("/api/calendars", { retries: 0, isCurrent: () => true });
  await client.put("/api/events/{id}", {
    path: { id },
    body: { encryptedContent: "sealed", allDay: true },
  });
  const { events } = await client.get("/api/events", {
    query: { start: "a", end: "b" },
  });
  const color: string | null | undefined = events[0]?.color;
  await client.post("/api/events/{id}/rsvp", {
    path: { id },
    body: { status: "accepted" },
  });
  return (
    (await client.get("/api/events/{id}", { path: { id } })).start ??
    new Date(color ?? "")
  );
}
