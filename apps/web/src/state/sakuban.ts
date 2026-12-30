import { createSakubanEnvironmentAtoms } from "@t3tools/client-runtime/sakuban";

import { connectionAtomRuntime } from "../connection/runtime";

export const sakubanEnvironment = createSakubanEnvironmentAtoms(connectionAtomRuntime);
