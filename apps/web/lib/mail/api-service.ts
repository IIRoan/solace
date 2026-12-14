import { MailApiService } from "@workspace/calendar-client";
import { httpClient } from "@/lib/api-clients";

export const mailDemoApiService = new MailApiService(httpClient);
