// Entry point for the linejs backend. globals must be evaluated before any
// linejs module (bare `Buffer` global for thrift), hence the import order.

import "./globals";
import { LinejsBackend } from "./backend";

export { LinejsBackend };
export { BrowserStorage } from "./storage";
export { ObsDisabledError, resolveEndpoint } from "./fetch";
