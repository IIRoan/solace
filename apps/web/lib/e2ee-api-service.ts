import { E2eeApiService } from "@workspace/calendar-client";
import { httpClient } from "./api-clients";

export const e2eeApiService = new E2eeApiService(httpClient);
