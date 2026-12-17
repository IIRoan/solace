/** Validate the E2E GitHub Actions workflows with checksum-pinned actionlint. */
import { join } from "node:path";

import { glob, host, REPO, unpack } from "./common.ts";

const workflows = glob("{native-e2e*,web-e2e,ci-heal}.yml", join(REPO, ".github/workflows"));
host.run([unpack("actionlint", "actionlint"), ...workflows]);
