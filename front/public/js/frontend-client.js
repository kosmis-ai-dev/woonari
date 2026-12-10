/** CR-048 / T-079: screen development uses examples until API integration. */
import { createAuthClient } from "./auth-api.js";
import { createMockAuthClient } from "./mock-client.js";

export function frontendDataMode(value = import.meta.env?.VITE_WOONARI_DATA_MODE) {
  return value === "api" ? "api" : "mock";
}

export function createFrontendClient(options) {
  return frontendDataMode() === "api" ? createAuthClient(options) : createMockAuthClient(options);
}
