import { config } from "zod";

// The web CSP has no 'unsafe-eval', so Zod must not probe `new Function` for its JIT; the interpreter is as correct.
config({ jitless: true });

export * from "zod";
